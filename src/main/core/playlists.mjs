// 音匣 · 歌单（M2）：手动歌单（position 排序）+ 智能歌单（规则引擎）+ M3U8
import { nowIso } from './db.mjs'

export function listPlaylists(db) {
  const pls = db.prepare(`
    SELECT p.id, p.name, p.kind, p.rules_json, p.created_at AS createdAt,
           (SELECT COUNT(*) FROM playlist_items i WHERE i.playlist_id=p.id) AS count
    FROM playlists p ORDER BY p.id`).all()
  return pls.map((p) => ({ ...p, rules: p.rules_json ? JSON.parse(p.rules_json) : null }))
}

export function createPlaylist(db, name, kind = 'manual', rules = null) {
  db.prepare('INSERT INTO playlists(name, kind, rules_json, created_at) VALUES(?,?,?,?)')
    .run(name, kind, rules ? JSON.stringify(rules) : null, nowIso())
  return listPlaylists(db)
}

export function renamePlaylist(db, id, name) {
  db.prepare('UPDATE playlists SET name=? WHERE id=?').run(name, id)
  return listPlaylists(db)
}

export function deletePlaylist(db, id) {
  db.prepare('DELETE FROM playlist_items WHERE playlist_id=?').run(id)
  db.prepare('DELETE FROM playlists WHERE id=?').run(id)
  return listPlaylists(db)
}

export function setSmartRules(db, id, rules) {
  db.prepare("UPDATE playlists SET kind='smart', rules_json=? WHERE id=?").run(JSON.stringify(rules), id)
  return listPlaylists(db)
}

const TRACK_COLS = `t.id, t.path, t.title, t.artist, t.album, t.format, t.duration_s AS duration,
  t.rating, t.favorite, t.play_count AS playCount, t.last_played_at AS lastPlayedAt,
  t.sample_rate AS sampleRate, t.bit_depth AS bitDepth, t.cover_path AS cover, t.added_at AS addedAt, t.missing`

/** 歌单曲目：手动=position 序；智能=规则动态求值 */
export function playlistTracks(db, id) {
  const pl = db.prepare('SELECT * FROM playlists WHERE id=?').get(id)
  if (!pl) return []
  if (pl.kind === 'smart') {
    const rules = pl.rules_json ? JSON.parse(pl.rules_json) : null
    const all = db.prepare(`SELECT ${TRACK_COLS} FROM tracks t WHERE t.missing=0 ORDER BY t.id`).all()
    return rules ? all.filter((t) => evalRules(t, rules)) : []
  }
  return db.prepare(`
    SELECT ${TRACK_COLS}, i.position
    FROM playlist_items i JOIN tracks t ON t.id=i.track_id
    WHERE i.playlist_id=? ORDER BY i.position`).all(id)
}

export function addToPlaylist(db, playlistId, trackIds) {
  const pl = db.prepare('SELECT kind FROM playlists WHERE id=?').get(playlistId)
  if (!pl || pl.kind === 'smart') return false // 智能歌单不接受手动添加
  const max = db.prepare('SELECT COALESCE(MAX(position),0) AS m FROM playlist_items WHERE playlist_id=?').get(playlistId).m
  const ins = db.prepare('INSERT OR IGNORE INTO playlist_items(playlist_id, track_id, position, added_at) VALUES(?,?,?,?)')
  const tx = db.transaction((ids) => {
    ids.forEach((tid, k) => ins.run(playlistId, tid, max + 1 + k, nowIso()))
  })
  tx(trackIds)
  return true
}

export function removeFromPlaylist(db, playlistId, trackIds) {
  const del = db.prepare('DELETE FROM playlist_items WHERE playlist_id=? AND track_id=?')
  const tx = db.transaction((ids) => ids.forEach((tid) => del.run(playlistId, tid)))
  tx(trackIds)
  normalizePositions(db, playlistId)
  return true
}

export function moveInPlaylist(db, playlistId, trackId, dir) {
  const items = db.prepare('SELECT track_id, position FROM playlist_items WHERE playlist_id=? ORDER BY position').all(playlistId)
  const idx = items.findIndex((it) => it.track_id === trackId)
  const j = idx + dir
  if (idx < 0 || j < 0 || j >= items.length) return false
  const a = items[idx]
  const b = items[j]
  const upd = db.prepare('UPDATE playlist_items SET position=? WHERE playlist_id=? AND track_id=?')
  const tx = db.transaction(() => {
    upd.run(b.position, playlistId, a.track_id)
    upd.run(a.position, playlistId, b.track_id)
  })
  tx()
  return true
}

function normalizePositions(db, playlistId) {
  const items = db.prepare('SELECT track_id FROM playlist_items WHERE playlist_id=? ORDER BY position').all(playlistId)
  const upd = db.prepare('UPDATE playlist_items SET position=? WHERE playlist_id=? AND track_id=?')
  const tx = db.transaction(() => items.forEach((it, k) => upd.run(k + 1, playlistId, it.track_id)))
  tx()
}

// ---- 智能规则求值 ----
// rules = { match: 'all'|'any', conditions: [{field, op, value}] }
// field: rating|favorite|playCount|format|sampleRate|album|artist|year|addedDays
// op: gte|lte|eq|contains
const OP_FN = {
  gte: (v, x) => v >= x,
  lte: (v, x) => v <= x,
  eq: (v, x) => String(v).toLowerCase() === String(x).toLowerCase(),
  contains: (v, x) => String(v || '').toLowerCase().includes(String(x).toLowerCase())
}

export function evalRules(track, rules) {
  const fns = Object.values(OP_FN)
  if (!rules || !Array.isArray(rules.conditions) || !rules.conditions.length) return true
  const results = rules.conditions.map((c) => {
    const fn = OP_FN[c.op] || fns.eq
    let v = track[c.field]
    if (c.field === 'favorite') v = !!track.favorite
    if (c.field === 'addedDays') {
      v = Math.floor((Date.now() - Date.parse(track.addedAt || 0)) / 86400000)
    }
    return fn(v, c.value)
  })
  return rules.match === 'any' ? results.some(Boolean) : results.every(Boolean)
}
