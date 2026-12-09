// 音匣 · 用户数据目录解析与一次性迁移（0.6.0）
// 背景：0.5.x 及以前数据放在安装目录旁的 data\，NSIS 覆盖安装会连同删掉，曲库跟着丢。
// 0.6.0 起统一放到 %APPDATA%\音匣\data（Electron userData 下），安装目录与数据彻底解耦。
// 迁移只在「新位置还没有库 + 旧位置有库」时发生一次；带备份、失败回滚，任何异常都不会阻止启动。
import { existsSync, mkdirSync, cpSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

const MIGRATE_ITEMS = ['library', 'covers', 'peaks', 'settings.json', 'backup']

/** 目录里是否有一份可用的 library.db（大小 > 0） */
export function hasLibrary(dir) {
  try {
    return statSync(join(dir, 'library', 'library.db')).size > 0
  } catch {
    return false
  }
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

/**
 * 解析数据目录，必要时把旧安装目录里的数据迁过来。
 * @returns {{dir:string, migrated:boolean, reason:string, backup?:string, legacy?:string, error?:string}}
 */
export function resolveDataDir({ packaged, exeDir, appPath, userDataDir, log }) {
  const legacy = packaged ? join(exeDir, 'data') : join(appPath, 'data')
  if (!packaged) return { dir: legacy, migrated: false, reason: 'dev' }

  const target = join(userDataDir, 'data')
  if (hasLibrary(target)) return { dir: target, migrated: false, reason: 'already-migrated' }

  if (!hasLibrary(legacy)) {
    try {
      mkdirSync(target, { recursive: true })
    } catch {
      /* 建目录失败不影响后续 bootLog 自行 mkdir */
    }
    return { dir: target, migrated: false, reason: 'fresh' }
  }

  const ts = stamp()
  const backup = target + '.bak-' + ts
  const tmp = target + '.tmp-' + ts
  try {
    if (existsSync(target)) renameSync(target, backup)
    mkdirSync(tmp, { recursive: true })
    for (const name of MIGRATE_ITEMS) {
      const src = join(legacy, name)
      if (!existsSync(src)) continue
      cpSync(src, join(tmp, name), { recursive: true, force: true })
    }
    if (!hasLibrary(tmp)) throw new Error('迁移后校验失败：library.db 缺失或为空')
    renameSync(tmp, target)
    log && log('datadir: 迁移完成 ' + legacy + ' -> ' + target + '（新位置旧内容备份：' + backup + '；旧目录原样保留）')
    return { dir: target, migrated: true, reason: 'migrated', backup, legacy }
  } catch (err) {
    const msg = err && err.message ? err.message : String(err)
    try {
      if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    try {
      if (!existsSync(target) && existsSync(backup)) renameSync(backup, target)
    } catch {
      /* ignore */
    }
    log && log('datadir: 迁移失败，本次回退使用旧目录 ' + legacy + ' — ' + msg)
    return { dir: legacy, migrated: false, reason: 'migrate-failed', error: msg, backup }
  }
}
