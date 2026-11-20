// 音匣 · 批量操作台（M2）：批量收藏/打星/移出曲库
import { unlinkSync } from 'node:fs'
import { nowIso } from './db.mjs'

export function batchFavorite(db, ids, fav) {
  const upd = db.prepare('UPDATE tracks SET favorite=? WHERE id=?')
  const tx = db.transaction(() => ids.forEach((id) => upd.run(fav ? 1 : 0, id)))
  tx()
  return ids.length
}

export function batchRating(db, ids, rating) {
  const r = Math.max(0, Math.min(10, Math.round(rating || 0)))
  const upd = db.prepare('UPDATE tracks SET rating=? WHERE id=?')
  const tx = db.transaction(() => ids.forEach((id) => upd.run(r, id)))
  tx()
  return ids.length
}

/**
 * 移出曲库：删除记录；deleteFiles=true 时同时删源文件（UI 侧需二次确认）。
 * 返回 {removed, filesDeleted, errors}
 */
export function removeTracks(db, ids, { deleteFiles = false } = {}) {
  const paths = db.prepare('SELECT id, path FROM tracks WHERE id IN (' + ids.map(() => '?').join(',') + ')').all(...ids)
  const del = db.prepare('DELETE FROM tracks WHERE id=?')
  const delItems = db.prepare('DELETE FROM playlist_items WHERE track_id=?')
  let filesDeleted = 0
  const errors = []
  const tx = db.transaction(() => {
    for (const p of paths) {
      delItems.run(p.id)
      del.run(p.id)
      if (deleteFiles) {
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
  return { removed: paths.length, filesDeleted, errors }
}

/** 播放历史记录数（统计页用） */
export function statsSummary(db) {
  const s = db.prepare(`
    SELECT COUNT(*) AS tracks,
           SUM(favorite) AS favorites,
           SUM(CASE WHEN rating>0 THEN 1 ELSE 0 END) AS rated,
           (SELECT COUNT(*) FROM play_history) AS plays
    FROM tracks WHERE missing=0`).get()
  return s
}
