// 音匣 · 重复歌曲检测（M6 顺序3）：元数据聚类（规范化标题+艺人+时长±2s）
// 指纹阶段（chromaprint）留 P2。合并保留：用户数据 MAX 并入保留行，其余删除记录（可选删文件）。
import { unlinkSync } from 'node:fs'
import { nowIso } from './db.mjs'

function normKey(title, artist, duration) {
  const clean = (s) => String(s || '').toLowerCase().replace(/[\s'"（）()【】\[\]~·.-]+/g, '')
  const d = Math.round(Number(duration) || 0)
  return clean(title) + '|' + clean(artist) + '|' + (d ? Math.round(d) : '?')
}

/** 扫描重复分组：返回 [{key, rows}]（仅含 ≥2 行的组，行按 missing/rating/收藏优先排序） */
export function scanDuplicates(db) {
  const rows = db.prepare(`
    SELECT id, path, title, artist, album, format, duration_s AS duration,
           rating, favorite, play_count AS playCount, sample_rate AS sampleRate,
           bit_depth AS bitDepth, filesize, added_at AS addedAt, missing
    FROM tracks`).all()
  const groups = new Map()
  for (const r of rows) {
    const key = normKey(r.title, r.artist, r.duration)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(r)
  }
  const out = []
  let gi = 0
  for (const [key, list] of groups) {
    if (list.length < 2) continue
    // 推荐保留：missing=0 优先 → 评分高 → 收藏 → 播放多 → 文件大（无损可能性）
    const sorted = [...list].sort((a, b) =>
      (a.missing - b.missing) || (b.rating - a.rating) || (b.favorite - a.favorite) ||
      (b.playCount - a.playCount) || (b.filesize - a.filesize))
    out.push({ gid: ++gi, key, keep: sorted[0].id, rows: sorted })
  }
  return out
}

/**
 * 处理一组重复：保留 keepId，其余删除记录（merge=true 时用户数据 MAX 并入保留行）。
 * deleteFiles=true 同时删除被移除行的源文件（需 UI 二次确认）。
 */
export function resolveDuplicates(db, keepId, removeIds, { deleteFiles = false, merge = true } = {}) {
  const keep = db.prepare('SELECT id, rating, favorite, play_count, last_played_at FROM tracks WHERE id=?').get(keepId)
  if (!keep) return { removed: 0, filesDeleted: 0, errors: ['保留行不存在'] }
  const upd = db.prepare('UPDATE tracks SET rating=MAX(rating,?), favorite=MAX(favorite,?), play_count=MAX(play_count,?), last_played_at=COALESCE(?,last_played_at) WHERE id=?')
  const delTrack = db.prepare('DELETE FROM tracks WHERE id=?')
  const delItems = db.prepare('DELETE FROM playlist_items WHERE track_id=?')
  const getPath = db.prepare('SELECT path FROM tracks WHERE id=?')
  let removed = 0
  let filesDeleted = 0
  const errors = []
  const tx = db.transaction(() => {
    if (merge) {
      // MAX 合并：保留行与全部被移除行的用户数据取最大，last_played_at 取最新
      let maxR = keep.rating
      let maxF = keep.favorite
      let maxP = keep.play_count
      let maxL = keep.last_played_at
      const ph = db.prepare('SELECT rating, favorite, play_count, last_played_at FROM tracks WHERE id=?')
      for (const rid of removeIds) {
        if (rid === keepId) continue
        const r = ph.get(rid)
        if (!r) continue
        maxR = Math.max(maxR, r.rating)
        maxF = Math.max(maxF, r.favorite)
        maxP = Math.max(maxP, r.play_count)
        if (r.last_played_at && (!maxL || r.last_played_at > maxL)) maxL = r.last_played_at
      }
      upd.run(maxR, maxF, maxP, maxL, keep.id)
    }
    for (const rid of removeIds) {
      if (rid === keepId) continue
      const p = getPath.get(rid)
      delItems.run(rid)
      delTrack.run(rid)
      removed++
      if (deleteFiles && p) {
        try {
          unlinkSync(p.path)
          filesDeleted++
        } catch (e) {
          errors.push(`${p.path}: ${e.message}`)
        }
      }
    }
  })
  tx()
  return { removed, filesDeleted, errors, mergedAt: merge ? nowIso() : null }
}
