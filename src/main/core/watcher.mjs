// 音匣 · 实时文件监视（M0）——chokidar 增量同步
import chokidar from 'chokidar'
import { existsSync } from 'node:fs'
import { extname, basename } from 'node:path'
import { AUDIO_EXT, buildTrackRow, UPSERT_SQL } from './scanner.mjs'

let watcher = null

/** 监听目录列表；重复调用会关闭旧监视器后重建。 */
export function startWatcher(db, folders, coversDir, onEvent) {
  stopWatcher()
  // 只监听真实存在的目录：外接竘拔掉后�hokidar 会对不存在的盘符朧l%NKNOWN招给，
  // 异常头到主进爱会弹“A JavaScript error occurred in the main process”并卡住界面（0.5.0 实店）。
  const live = (folders || []).filter((f) => {
    try {
      return typeof f === 'string' && f.length > 0 && existsSync(f)
    } catch {
      return false
    }
  })
  if (!live.length) return
  watcher = chokidar.watch(live, {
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
  watcher.on('error', (err) => onEvent?.({ type: 'error', file: '', error: err?.message || String(err) }))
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
