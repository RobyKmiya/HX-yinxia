// 音匣 · 实时文件监视（M0）——chokidar 增量同步
import chokidar from 'chokidar'
import { extname, basename } from 'node:path'
import { AUDIO_EXT, buildTrackRow, UPSERT_SQL } from './scanner.mjs'

let watcher = null

/** 监听目录列表；重复调用会关闭旧监视器后重建。 */
export function startWatcher(db, folders, coversDir, onEvent) {
  stopWatcher()
  if (!folders.length) return
  watcher = chokidar.watch(folders, {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 1500, pollInterval: 200 }
  })
  const upsert = db.prepare(UPSERT_SQL)
  const markMissing = db.prepare('UPDATE tracks SET missing=1 WHERE path=?')

  const ingest = async (file) => {
    if (!AUDIO_EXT.has(extname(file).toLowerCase())) return
    try {
      const row = await buildTrackRow(file, coversDir)
      upsert.run(row)
      onEvent?.({ type: 'upserted', file: basename(file) })
    } catch (err) {
      onEvent?.({ type: 'error', file, error: err.message })
    }
  }
  watcher.on('add', (f) => ingest(f))
  watcher.on('change', (f) => ingest(f))
  watcher.on('unlink', (f) => {
    if (!AUDIO_EXT.has(extname(f).toLowerCase())) return
    markMissing.run(f)
    onEvent?.({ type: 'missing', file: basename(f) })
  })
}

export function stopWatcher() {
  if (watcher) {
    watcher.close().catch(() => {})
    watcher = null
  }
}
