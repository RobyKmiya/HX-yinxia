// 音匣 · 封面检索与导入（0.5.0）
// 目标：本地曲目缺封面时，按「歌名 + 艺人（+ 专辑）」联网检索候选封面，
// 高置信度直接落盘导入；识别不对时用户在界面上改选 / 手填链接 / 本地换图。
//
// 设计约束：
// - 纯 Node（不依赖 electron），可被 CLI 测试直接调用；
// - 只写曲库缓存目录（covers/），不碰音频文件本体，避免污染用户的原始文件；
// - 每个候选都带 score（0~100）与来源，人工确认路径与自动路径共用同一套打分。
import { mkdirSync, writeFileSync, statSync, copyFileSync, existsSync } from 'node:fs'
import { join, extname } from 'node:path'
import { createHash } from 'node:crypto'
import { nowIso } from './db.mjs'

const UA = 'YinXia/0.5 (+personal local music library)'
const FETCH_TIMEOUT_MS = 9000

/** 自动导入的置信度门槛：低于此值只作为候选给用户看，不自动覆盖 */
export const AUTO_APPLY_MIN_SCORE = 80

export function normText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[（(【\[].*?[)）】\]]/g, ' ') // 去掉括注（Remaster/Live/版）
    .replace(/[\s\-_.,、·'"!?！？：:;；&+]/g, '')
    .replace(/\bfeat\b.*$/, '')
    .trim()
}

/** 0~1 相似度：完全相等 1；包含关系 0.8；否则按编辑距离衰减 */
export function similarity(a, b) {
  const x = normText(a)
  const y = normText(b)
  if (!x || !y) return 0
  if (x === y) return 1
  if (x.includes(y) || y.includes(x)) return 0.8
  const dist = levenshtein(x, y)
  return Math.max(0, 1 - dist / Math.max(x.length, y.length))
}

function levenshtein(a, b) {
  if (a === b) return 0
  const m = a.length
  const n = b.length
  if (!m) return n
  if (!n) return m
  let prev = new Array(n + 1)
  let cur = new Array(n + 1)
  for (let j = 0; j <= n; j++) prev[j] = j
  for (let i = 1; i <= m; i++) {
    cur[0] = i
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
    }
    ;[prev, cur] = [cur, prev]
  }
  return prev[n]
}

/**
 * 候选与曲目的匹配分。艺人是强约束：艺人完全不符时显著扣分，
 * 避免「同名单曲」把封面换个乐队（例如同名 Different 曲）。
 */
export function scoreCandidate(track, cand) {
  const tTitle = similarity(track.title, cand.title)
  const tArtist = track.artist ? similarity(track.artist, cand.artist) : 0.6 // 曲目无艺人信息时中性处理
  const tAlbum = track.album && cand.album ? similarity(track.album, cand.album) : 0
  let score = 100 * (0.58 * tTitle + 0.32 * tArtist + 0.1 * tAlbum)
  if (track.artist && normText(track.artist) && normText(cand.artist) && tArtist < 0.34) {
    score *= 0.55 // 艺人基本不是同一个人：不允许自动导入
  }
  if (!track.artist && tTitle === 1) score = Math.max(score, 72)
  return Math.round(Math.max(0, Math.min(100, score)))
}

async function getJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

/** iTunes Search：覆盖华语/欧美主流，返回 artworkUrl100 → 升到 600 */
async function searchItunes(q, limit) {
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=song&limit=${limit}&country=cn`
  const data = await getJson(url)
  return (data.results || [])
    .filter((r) => r.artworkUrl100)
    .map((r) => ({
      source: 'itunes',
      sourceId: String(r.trackId || ''),
      title: r.trackName || '',
      artist: r.artistName || '',
      album: r.collectionName || '',
      coverUrl: String(r.artworkUrl100).replace(/\/\d+x\d+bb\./, '/600x600bb.'),
      thumbUrl: r.artworkUrl100
    }))
}

/** Deezer：无需 Key，封面可到 1000px，作为 iTunes 的补充源 */
async function searchDeezer(q, limit) {
  const url = `https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=${limit}`
  const data = await getJson(url)
  return (data.data || [])
    .filter((r) => r.album && (r.album.cover_big || r.album.cover_xl))
    .map((r) => ({
      source: 'deezer',
      sourceId: String(r.id || ''),
      title: r.title || '',
      artist: (r.artist && r.artist.name) || '',
      album: (r.album && r.album.title) || '',
      coverUrl: r.album.cover_xl || r.album.cover_big,
      thumbUrl: r.album.cover_big || r.album.cover_medium
    }))
}

/**
 * 联网检索候选封面（不落盘）。
 * @param {{title:string, artist?:string|null, album?:string|null}} track
 * @returns {Promise<Array<{source:string,title:string,artist:string,album:string,coverUrl:string,thumbUrl:string,score:number}>>}
 */
export async function searchOnline(track, { limit = 8, minScore = 0 } = {}) {
  const title = String(track.title || '').trim()
  if (!title) return []
  const q = [track.artist, title].filter(Boolean).join(' ')
  const results = await Promise.allSettled([searchItunes(q, limit), searchDeezer(q, limit)])
  const merged = []
  const seen = new Set()
  for (const r of results) {
    if (r.status !== 'fulfilled') continue
    for (const c of r.value) {
      const key = `${normText(c.title)}|${normText(c.artist)}|${normText(c.album)}`
      if (seen.has(key)) continue
      seen.add(key)
      merged.push({ ...c, score: scoreCandidate(track, c) })
    }
  }
  merged.sort((a, b) => b.score - a.score)
  return merged.filter((c) => c.score >= minScore).slice(0, limit)
}

/** 下载封面到缓存目录，返回本地路径 */
export async function downloadCover(url, coversDir, { force = false } = {}) {
  if (!/^https?:\/\//i.test(String(url || ''))) throw new Error('封面地址无效')
  mkdirSync(coversDir, { recursive: true })
  const hash = createHash('sha1').update(String(url)).digest('hex').slice(0, 16)
  const head = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15000) })
  if (!head.ok) throw new Error(`下载失败 HTTP ${head.status}`)
  const type = String(head.headers.get('content-type') || '')
  const ext = type.includes('png') ? '.png' : type.includes('webp') ? '.webp' : '.jpg'
  const file = join(coversDir, `online-${hash}${ext}`)
  const buf = Buffer.from(await head.arrayBuffer())
  if (buf.length < 1024) throw new Error('封面内容过小，疑似失败')
  if (!force && existsSync(file) && statSync(file).size === buf.length) return file
  writeFileSync(file, buf)
  return file
}

/** 把封面写进曲目行（标记来源与是否人工确认） */
export function applyCoverPath(db, trackId, coverPath, { source = 'manual', manual = 1 } = {}) {
  db.prepare(
    `UPDATE tracks SET cover_path=?, cover_source=?, cover_manual=?, cover_updated_at=? WHERE id=?`
  ).run(coverPath, source, manual ? 1 : 0, nowIso(), trackId)
  return db.prepare('SELECT id, cover_path AS cover, cover_source AS coverSource FROM tracks WHERE id=?').get(trackId)
}

export function clearCover(db, trackId) {
  db.prepare(
    `UPDATE tracks SET cover_path=NULL, cover_source=NULL, cover_manual=0, cover_updated_at=? WHERE id=?`
  ).run(nowIso(), trackId)
  return true
}

/** 复制用户选定的本地图片到缓存目录（不改原文件） */
export function importLocalCover(srcPath, coversDir) {
  const st = statSync(srcPath)
  if (!st.isFile()) throw new Error('不是文件')
  const ext = extname(srcPath).toLowerCase()
  if (!['.jpg', '.jpeg', '.png', '.webp', '.bmp'].includes(ext)) throw new Error('仅支持 jpg/png/webp/bmp')
  mkdirSync(coversDir, { recursive: true })
  const hash = createHash('sha1').update(`${srcPath}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16)
  const dest = join(coversDir, `local-${hash}${ext === '.jpeg' ? '.jpg' : ext}`)
  copyFileSync(srcPath, dest)
  return dest
}

/**
 * 单曲检索并（按需）自动导入。
 * @returns {{trackId:number, applied:boolean, cover?:string, candidates:Array}}
 */
export async function autoCoverForTrack(db, trackId, coversDir, { minScore = AUTO_APPLY_MIN_SCORE } = {}) {
  const track = db.prepare('SELECT id, title, artist, album, cover_path, cover_manual, missing FROM tracks WHERE id=?').get(trackId)
  if (!track) return { trackId, applied: false, candidates: [] }
  if (track.cover_manual) return { trackId, applied: false, skipped: 'manual', candidates: [] }
  const candidates = await searchOnline(track, { limit: 6 })
  db.prepare('UPDATE tracks SET cover_checked_at=? WHERE id=?').run(nowIso(), trackId)
  const best = candidates[0]
  if (!best || best.score < minScore) return { trackId, applied: false, candidates }
  const file = await downloadCover(best.coverUrl, coversDir)
  applyCoverPath(db, trackId, file, { source: best.source, manual: 0 })
  return { trackId, applied: true, cover: file, candidates, score: best.score }
}

/**
 * 批量补封面：默认只做「缺封面」的曲目，逐首串行（对公共接口友好）。
 * onProgress({done,total,current,applied,skipped,failed})
 */
export async function batchAutoCover(db, coversDir, opts = {}) {
  const {
    ids = null,
    onlyMissing = true,
    minScore = AUTO_APPLY_MIN_SCORE,
    limit = 500,
    onProgress,
    shouldStop = () => false
  } = opts

  let rows
  if (Array.isArray(ids) && ids.length) {
    const ph = ids.map(() => '?').join(',')
    rows = db.prepare(`SELECT id FROM tracks WHERE missing=0 AND id IN (${ph})`).all(...ids)
  } else {
    rows = db.prepare(
      onlyMissing
        ? 'SELECT id FROM tracks WHERE missing=0 AND (cover_path IS NULL OR cover_path=\'\') AND cover_manual=0 LIMIT ?'
        : 'SELECT id FROM tracks WHERE missing=0 AND cover_manual=0 LIMIT ?'
    ).all(limit)
  }

  const stat = { total: rows.length, done: 0, applied: 0, skipped: 0, failed: 0, stopped: false }
  for (const r of rows) {
    if (shouldStop()) {
      stat.stopped = true
      break
    }
    const detail = db.prepare('SELECT id, title FROM tracks WHERE id=?').get(r.id)
    try {
      const res = await autoCoverForTrack(db, r.id, coversDir, { minScore })
      if (res.applied) stat.applied++
      else stat.skipped++
    } catch {
      stat.failed++
    }
    stat.done++
    onProgress?.({ ...stat, current: detail ? detail.title : '' })
  }
  return stat
}
