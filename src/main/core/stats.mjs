// 音匣 · 播放统计与用户数据（M1）
import { nowIso } from './db.mjs'

/** 开始播放：play_count++ / last_played_at 更新 */
export function recordPlayStart(db, trackId) {
  db.prepare('UPDATE tracks SET play_count=play_count+1, last_played_at=? WHERE id=?').run(nowIso(), trackId)
}

/** 播放结束/切换：写历史行（completed = 播完标志） */
export function recordPlayEnd(db, trackId, playedMs, completed) {
  db.prepare('INSERT INTO play_history(track_id, played_at, played_ms, completed) VALUES(?,?,?,?)').run(
    trackId, nowIso(), Math.max(0, Math.round(playedMs)), completed ? 1 : 0
  )
}

export function setRating(db, trackId, rating) {
  const r = Math.max(0, Math.min(10, Math.round(rating || 0)))
  db.prepare('UPDATE tracks SET rating=? WHERE id=?').run(r, trackId)
}

export function setFavorite(db, trackId, fav) {
  db.prepare('UPDATE tracks SET favorite=? WHERE id=?').run(fav ? 1 : 0, trackId)
}

export function getTrack(db, id) {
  return db.prepare(
    `SELECT id, path, title, artist, album, format, duration_s AS duration,
            rating, favorite, play_count AS playCount, last_played_at AS lastPlayedAt,
            sample_rate AS sampleRate, bit_depth AS bitDepth, cover_path AS cover
     FROM tracks WHERE id=?`
  ).get(id)
}
