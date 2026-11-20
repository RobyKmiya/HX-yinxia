// 音匣 · 用户数据备份（核心函数）：data → backup/<时间戳>/，滚动保留 KEEP 份
import { mkdirSync, cpSync, readdirSync, rmSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const KEEP = 7
const TODAY = () => new Date().toISOString().slice(0, 10)

/** 备份一次；同日已有备份则跳过（启动自动备份用）。返回 {done, dest, files} */
export function backupOnce(dataDir, backupRoot, { force = false } = {}) {
  if (!existsSync(dataDir)) return { done: false, reason: 'no-data-dir', files: 0 }
  if (!force && hasToday(backupRoot)) return { done: false, reason: 'today-exists', files: 0 }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const dest = join(backupRoot, stamp)
  mkdirSync(dest, { recursive: true })
  const items = ['library', 'settings.json', 'lyric-style.json']
  let files = 0
  for (const name of items) {
    const src = join(dataDir, name)
    if (!existsSync(src)) continue
    try {
      if (statSync(src).isDirectory()) {
        cpSync(src, join(dest, name), { recursive: true, force: true, filter: (f) => !f.includes('main-boot.log') })
      } else {
        cpSync(src, join(dest, name), { force: true })
      }
      files++
    } catch {}
  }
  rotate(backupRoot)
  return { done: true, dest, files }
}

function hasToday(backupRoot) {
  if (!existsSync(backupRoot)) return false
  const today = TODAY()
  return readdirSync(backupRoot).some((d) => d.startsWith(today))
}

function rotate(backupRoot) {
  try {
    const runs = readdirSync(backupRoot).filter((d) => /^\d{4}-\d{2}-\d{2}T/.test(d)).sort()
    while (runs.length > KEEP) {
      rmSync(join(backupRoot, runs.shift()), { recursive: true, force: true, maxRetries: 2, retryDelay: 300 })
    }
  } catch {}
}

export { KEEP }
