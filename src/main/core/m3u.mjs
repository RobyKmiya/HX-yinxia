// 音匣 · M3U8 播放列表导入导出（M2，UTF-8）
import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs'
import { join, basename } from 'node:path'
import { playlistTracks } from './playlists.mjs'
import { nowIso } from './db.mjs'

/** 导出歌单为 M3U8。返回 {written, missing} */
export function exportM3U(db, playlistId, outPath) {
  const tracks = playlistTracks(db, playlistId)
  const lines = ['#EXTM3U', '#EXTENC:UTF-8']
  for (const t of tracks) {
    lines.push(`#EXTINF:${Math.round(t.duration || -1)},${t.artist || ''} - ${t.title}`)
    lines.push(t.path)
  }
  writeFileSync(outPath, lines.join('\n') + '\n', 'utf8')
  return { written: tracks.length }
}

/**
 * 导出歌单并复制歌曲文件到目录（拷车/搬家场景）。
 */
export function exportM3UCopy(db, playlistId, outDir) {
  mkdirSync(outDir, { recursive: true })
  const tracks = playlistTracks(db, playlistId)
  const lines = ['#EXTM3U', '#EXTENC:UTF-8']
  let copied = 0
  const errors = []
  for (const t of tracks) {
    const dest = join(outDir, basename(t.path))
    try {
      copyFileSync(t.path, dest)
      copied++
      lines.push(`#EXTINF:${Math.round(t.duration || -1)},${t.artist || ''} - ${t.title}`)
      lines.push(dest)
    } catch (e) {
      errors.push(`${basename(t.path)}: ${e.message}`)
    }
  }
  const m3u = join(outDir, `歌单.m3u8`)
  writeFileSync(m3u, lines.join('\n') + '\n', 'utf8')
  return { written: tracks.length, copied, errors }
}

/**
 * 导入 M3U8 到歌单：按路径精确匹配库内曲目。
 * 返回 {matched, missingPaths}
 */
export function importM3U(db, playlistId, m3uPath) {
  const raw = readFileSync(m3uPath, 'utf8')
  const paths = raw.split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
  const find = db.prepare('SELECT id FROM tracks WHERE path=?')
  const matched = []
  const missingPaths = []
  for (const p of paths) {
    const row = find.get(p) || find.get(p.replace(/\//g, '\\')) || find.get(p.replace(/\\/g, '/'))
    if (row) matched.push(row.id)
    else missingPaths.push(p)
  }
  if (matched.length) addToPlaylist(db, playlistId, matched)
  return { matched: matched.length, missingPaths }
}

// addToPlaylist 循环依赖：m3u → playlists；此文件内自行实现插入逻辑
function addToPlaylist(db, playlistId, trackIds) {
  const max = db.prepare('SELECT COALESCE(MAX(position),0) AS m FROM playlist_items WHERE playlist_id=?').get(playlistId).m
  const ins = db.prepare('INSERT OR IGNORE INTO playlist_items(playlist_id, track_id, position, added_at) VALUES(?,?,?,?)')
  const tx = db.transaction(() => trackIds.forEach((tid, k) => ins.run(playlistId, tid, max + 1 + k, nowIso())))
  tx()
}
