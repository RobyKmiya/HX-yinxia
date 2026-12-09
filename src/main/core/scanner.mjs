// 音匣 · 曲库扫描器（M0）——不含 electron，可被 CLI 冒烟直接调用
import { readdirSync, statSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, basename, extname, normalize, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { parseFile } from 'music-metadata'
import { nowIso } from './db.mjs'

export const AUDIO_EXT = new Set([
  '.mp3', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.wav', '.aif', '.aiff',
  '.ape', '.wv', '.tta', '.dsf', '.dff', '.wma'
])

export const UPSERT_SQL = `INSERT INTO tracks (
  path, filesize, title, artist, album, album_artist, genre, year, track_no, disc,
  duration_s, bitrate, sample_rate, bit_depth, channels, format, container,
  cover_path, added_at, modified_at, missing
) VALUES (
  @path, @filesize, @title, @artist, @album, @albumArtist, @genre, @year, @trackNo, @disc,
  @duration, @bitrate, @sampleRate, @bitDepth, @channels, @format, @container,
  @cover, @addedAt, @modifiedAt, 0
)
ON CONFLICT(path) DO UPDATE SET
  filesize=@filesize, title=@title, artist=@artist, album=@album, album_artist=@albumArtist,
  genre=@genre, year=@year, track_no=@trackNo, disc=@disc,
  duration_s=@duration, bitrate=@bitrate, sample_rate=@sampleRate,
  bit_depth=@bitDepth, channels=@channels, format=@format, container=@container,
  cover_path=CASE WHEN @cover IS NULL AND tracks.cover_manual=1 THEN tracks.cover_path ELSE @cover END,
  modified_at=@modifiedAt, missing=0`

/** 路径规范化比较键：统一分隔符 + 小写 */
export function normPath(p) {
  return String(p).replace(/\/+/g, '\\').toLowerCase()
}

/** 递归收集目录下全部音频文件 */
export function collectAudioFiles(folders) {
  const out = []
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return // 无权限/目录消失：跳过并在报告里体现
    }
    for (const e of entries) {
      const full = normalize(join(dir, e.name))
      if (e.isDirectory()) walk(full)
      else if (AUDIO_EXT.has(extname(e.name).toLowerCase())) out.push(full)
    }
  }
  // resolve（而非 normalize）：normalize 不解析盘符相对路径（'E:Music' 会指向 E 盘
  // 当前目录并产出断路径曲目——实测踩过），resolve 统一折叠成绝对路径
  for (const f of folders) walk(resolve(f))
  return out
}

/**
 * 扫描目录并入库（增量：按 path 冲突即更新元数据，不碰评分/收藏/播放统计）。
 * @returns {{scanned:number, added:number, updated:number, failed:number, errors:string[], missing:number}}
 */
export async function scanFolders(db, folders, coversDir, onProgress) {
  const files = collectAudioFiles(folders)
  // 目录级命名方向预投票（同目录整批同向，见 guessArtistTitleConvention）
  const stemsByDir = new Map()
  for (const f of files) {
    const d = dirnameOf(f)
    if (!stemsByDir.has(d)) stemsByDir.set(d, [])
    stemsByDir.get(d).push(basename(f, extname(f)))
  }
  const convByDir = new Map()
  for (const [d, stems] of stemsByDir) convByDir.set(d, guessArtistTitleConvention(stems))
  const seen = new Set()
  let added = 0
  let updated = 0
  let failed = 0
  const errors = []

  const upsert = db.prepare(UPSERT_SQL)
  const markMissing = db.prepare('UPDATE tracks SET missing=1 WHERE path=? AND missing=0')

  for (let i = 0; i < files.length; i++) {
    const file = files[i]
    onProgress?.({ total: files.length, done: i, file: basename(file) })
    try {
      const row = await buildTrackRow(file, coversDir, convByDir.get(dirnameOf(file)))
      seen.add(file)
      const existing = db.prepare('SELECT id FROM tracks WHERE path=?').get(file)
      upsert.run(row)
      existing ? updated++ : added++
    } catch (err) {
      // 标签解析失败（如小众容器）：仍以文件名兜底入库，时长播放时用 ffmpeg 补测。
      // 这里必须把原因留痕：旧版静默吞掉，导致「元数据全空」半年无人发现。
      errors.push(`${file}: 标签解析失败已按文件名兜底 — ${err.message}`)
      try {
        const row = buildFallbackRow(file, convByDir.get(dirnameOf(file)))
        seen.add(file)
        const existing = db.prepare('SELECT id FROM tracks WHERE path=?').get(file)
        upsert.run(row)
        existing ? updated++ : added++
      } catch (err2) {
        failed++
        errors.push(`${file}: 入库彻底失败 — ${err2.message}`)
      }
    }
  }

  // 扫过根目录里已消失的旧曲目 → 标记 missing（规范化比较，正反斜杠等价）
  const roots = folders.map((f) => normPath(f))
  const seenN = new Set([...seen].map((p) => normPath(p)))
  const stale = db.prepare(
    "SELECT id, path FROM tracks WHERE missing=0"
  ).all().filter(
    (r) => roots.some((root) => normPath(r.path).startsWith(root))
  )
  let missing = 0
  for (const r of stale) {
    if (!seenN.has(normPath(r.path))) {
      markMissing.run(r.path)
      missing++
    }
  }

  // 自愈：同一文件的历史行（分隔符/大小写变体）→ 把用户数据合并进现役行后删旧行
  missing += dedupeByNormPath(db)

  onProgress?.({ total: files.length, done: files.length, file: '' })
  return { scanned: files.length, added, updated, failed, errors, missing }
}

/** 规范化去重：missing=1 的旧行若与现役行同文件，合并 rating/favorite/playCount 后删除旧行 */
export function dedupeByNormPath(db) {
  const dead = db.prepare('SELECT id, path, rating, favorite, play_count FROM tracks WHERE missing=1').all()
  const aliveIdx = new Map()
  for (const r of db.prepare('SELECT id, path FROM tracks WHERE missing=0').all()) {
    aliveIdx.set(normPath(r.path), r.id)
  }
  let removed = 0
  const del = db.prepare('DELETE FROM tracks WHERE id=?')
  const delItems = db.prepare('DELETE FROM playlist_items WHERE track_id=?')
  const upd = db.prepare('UPDATE tracks SET rating=MAX(rating,?), favorite=MAX(favorite,?), play_count=MAX(play_count,?), last_played_at=COALESCE(?, last_played_at) WHERE id=?')
  const tx = db.transaction(() => {
    for (const d of dead) {
      const aliveId = aliveIdx.get(normPath(d.path))
      if (aliveId && aliveId !== d.id) {
        upd.run(d.rating, d.favorite, d.play_count, null, aliveId)
        delItems.run(d.id)
        del.run(d.id)
        removed++
      }
    }
  })
  tx()
  return removed
}

/** 修复 latin1 误读的 UTF-8 标签（RIFF INFO/部分 AIFF）：修复后 CJK 更多才采用 */
function fixMojibake(s) {
  if (!s) return s
  // latin1 误读 UTF-8 的特征：出现扩展拉丁区字符（Ã/Â/æ/å/ç…）
  if (!/[\u00c0-\u00ff]/.test(s)) return s
  try {
    const fixed = Buffer.from(s, 'latin1').toString('utf8')
    if (fixed.includes('\uFFFD')) return s
    const cjk = (t) => (t.match(/[\u4e00-\u9fff]/g) || []).length
    if (cjk(fixed) > cjk(s) && cjk(fixed) > 0) return fixed
  } catch {}
  return s
}

/**
 * 把标签值净化为 SQLite 可绑定的标量。
 * 坑：music-metadata v11 的 common.genre 是 string[]，直接绑会抛
 * "SQLite3 can only bind numbers, strings, bigints, buffers, and null"，
 * 而旧代码在 catch 里退化成文件名兜底行，导致该曲目**整条元数据连同
 * 时长/采样率/位深一起丢失**（真实 DSD 专辑 12 首全中招）。
 */
export function toScalar(v) {
  if (v === null || v === undefined) return null
  if (typeof v === 'bigint') return Number(v)
  if (Array.isArray(v)) {
    const parts = v.map((x) => (x === null || x === undefined ? '' : String(x))).filter(Boolean)
    return parts.length ? parts.join(', ') : null
  }
  if (typeof v === 'object') return null // Date/Buffer/嵌套对象一律不入这些列
  return v
}

/** 音质噪声括注（上传者把音质标注跟在文件名里）：剥离用 */
const QUALITY_TAG_RE = /【[^】]*(?:Hi-Res|hi-res|无损|黑胶|试听|4K|24bit|192k|320k)[^】]*】/gi

/**
 * 同目录命名方向投票（0.4.4）：无标签文件的「 - 」拆分方向整批一致（同一上传者/压制者）。
 * 信号：①【Hi-Res/无损/黑胶…】音质标签所在侧 = 艺人侧；②「」『』曲名引注起始侧 = 曲名侧。
 * 返回 'artist-first'（艺人在前，业界惯例默认）| 'title-first'（曲名在前，本批实测）。
 */
export function guessArtistTitleConvention(stems) {
  let titleFirst = 0
  let artistFirst = 0
  for (const raw of stems) {
    const stem = String(raw)
    const idx = stem.indexOf(' - ')
    if (idx <= 0) continue
    const left = stem.slice(0, idx).trim()
    const right = stem.slice(idx + 3).trim()
    if (!left || !right) continue
    const leftQ = QUALITY_TAG_RE.test(left)
    const rightQ = QUALITY_TAG_RE.test(right)
    if (rightQ && !leftQ) titleFirst++      // 音质标注在右 → 艺人在右 → 曲名在左
    else if (leftQ && !rightQ) artistFirst++
    if (/^[「『]/.test(left) && !/^[「『]/.test(right)) titleFirst++  // 曲名引注在左
    else if (/^[「『]/.test(right) && !/^[「『]/.test(left)) artistFirst++
  }
  return titleFirst > artistFirst ? 'title-first' : 'artist-first'
}

/** 按命名方向拆「艺人/曲名」，并剥离音质噪声括注；无 ' - ' 时返回 null（调用方整名兜底） */
export function splitArtistTitle(stem, convention) {
  const dash = String(stem).split(' - ')
  if (dash.length < 2 || /^\d{1,3}$/.test(dash[0].trim())) return null
  const strip = (x) => String(x).replace(QUALITY_TAG_RE, '').replace(/\s{2,}/g, ' ').trim()
  const left = strip(dash[0])
  const right = strip(dash.slice(1).join(' - '))
  if (!left || !right) return null
  return convention === 'title-first'
    ? { title: left, artist: right }
    : { artist: left, title: right }
}

/** 解析单个音频文件 → tracks 表行参数（含封面提取与文件名兜底） */
export async function buildTrackRow(file, coversDir, convention = 'artist-first') {
  const meta = await parseFile(file, { duration: true })
  const c = meta.common || {}
  c.title = fixMojibake(c.title)
  c.artist = fixMojibake(c.artist)
  c.album = fixMojibake(c.album)
  c.albumartist = fixMojibake(c.albumartist)
  const base = basename(file)
  const ext = extname(base).slice(1).toLowerCase()

  // 文件名兜底："Artist - Title.ext" → artist/title；"01 - Title" → 曲号+标题（艺人不猜）
  let title = c.title
  let artist = c.artist
  let trackNoFallback = null
  if (!title) {
    const stem = base.slice(0, base.length - extname(base).length)
    // 数字曲号头（"01 - Title"）任何命名方向下都是曲号，先于方向判定处理
    const headDash = stem.match(/^(\d{1,3})\s+-\s+(.+)$/)
    if (headDash) {
      trackNoFallback = parseInt(headDash[1], 10)
      title = headDash[2].trim()
    } else {
      const split = splitArtistTitle(stem, convention)
      if (split) {
        artist = artist || split.artist
        title = title || split.title
      } else {
        title = stem.replace(QUALITY_TAG_RE, '').replace(/\s{2,}/g, ' ').trim()
      }
      if (artist && !title) title = stem.trim()
    }
  }

  // 封面：取最大的内嵌图写缓存
  let cover = null
  const pics = c.picture || []
  if (pics.length && coversDir) {
    const best = pics.reduce((a, b) => (b.data.length > a.data.length ? b : a))
    const hash = createHash('sha1').update(best.data).digest('hex').slice(0, 16)
    const extPic = (best.format || 'image/jpeg').includes('png') ? 'png' : 'jpg'
    const coverFile = join(coversDir, `${hash}.${extPic}`)
    try {
      mkdirSync(coversDir, { recursive: true })
      writeFileSync(coverFile, best.data)
      cover = coverFile
    } catch {
      cover = null // 封面写失败不阻塞入库
    }
  }

  const stat = statSync(file)
  const row = {
    path: file,
    filesize: stat.size,
    title,
    artist: artist || null,
    album: c.album || basename(dirnameOf(file)), // 无专辑标签时用文件夹名
    albumArtist: c.albumartist || null,
    genre: c.genre || null,
    year: c.year || null,
    trackNo: c.track?.no ?? trackNoFallback,
    disc: c.disk?.no ?? null,
    duration: meta.format.duration || null,
    bitrate: meta.format.bitrate ? Math.round(meta.format.bitrate / 1000) : null,
    sampleRate: meta.format.sampleRate || null,
    bitDepth: meta.format.bitsPerSample || null,
    channels: meta.format.numberOfChannels || null,
    format: ext,
    container: meta.container || ext,
    cover,
    addedAt: nowIso(),
    modifiedAt: stat.mtime.toISOString()
  }
  // 兜底净化：任何一个非标量标签都不该拖垮整行（见 toScalar 注释）
  for (const k of Object.keys(row)) row[k] = toScalar(row[k])
  return row
}

/** 解析失败时的文件名兜底行（引擎B 格式播放时补测时长） */
export function buildFallbackRow(file, convention = 'artist-first') {
  const base = basename(file)
  const ext = extname(base).slice(1).toLowerCase()
  const stem = base.slice(0, base.length - extname(base).length)
  let title = stem.replace(QUALITY_TAG_RE, '').replace(/\s{2,}/g, ' ').trim()
  let artist = null
  const split = splitArtistTitle(stem, convention)
  if (split) {
    artist = split.artist
    title = split.title
  }
  const stat = statSync(file)
  return {
    path: file,
    filesize: stat.size,
    title,
    artist,
    album: basename(dirnameOf(file)),
    albumArtist: null,
    genre: null,
    year: null,
    trackNo: null,
    disc: null,
    duration: null,
    bitrate: null,
    sampleRate: null,
    bitDepth: null,
    channels: null,
    format: ext,
    container: ext,
    cover: null,
    addedAt: nowIso(),
    modifiedAt: stat.mtime.toISOString()
  }
}

function dirnameOf(p) {
  const i = p.lastIndexOf('\\')
  const j = p.lastIndexOf('/')
  const idx = Math.max(i, j)
  return idx > 0 ? p.slice(0, idx) : p
}
