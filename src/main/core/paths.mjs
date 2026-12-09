// 音匣 · 路径归一与失效目录隔离（0.5.2）
// 背景：历史库里出现过 'E:Music' 这类盘符相对路径，以及外接盘掉线后的失效路径。
// chokidar / fs 对它们做 lstat 会抛 UNKNOWN: unknown error，冒到主进程会弹错误框并杀进程。
// 这里统一做：归一化盘符路径 → 分类可用/失效 → 失效只标记（写日志 + settings.invalidFolders），不监听、不扫描。
import { existsSync, statSync, readdirSync } from 'node:fs'

/** 盘符相对路径 E:Music / E: → E:\Music / E:\；其余原样，去尾部分隔符并统一反斜杠 */
export function normalizeRoot(raw) {
  if (typeof raw !== 'string') return ''
  let p = raw.trim().replace(/\//g, '\\')
  if (!p) return ''
  const m = /^([A-Za-z]):(.*)$/.exec(p)
  if (m) {
    const rest = m[2]
    p = m[1].toUpperCase() + ':' + (rest.startsWith('\\') ? rest : '\\' + rest)
  }
  if (p.length > 3 && p.endsWith('\\')) p = p.replace(/\\+$/, '')
  return p
}

/** 目录是否真的可用：存在 + 是目录 + 能列目录（枚举失败=盘掉线/无权限/坏道） */
export function isUsableDir(p) {
  try {
    if (!p || !existsSync(p)) return false
    if (!statSync(p).isDirectory()) return false
    readdirSync(p, { withFileTypes: true })
    return true
  } catch {
    return false
  }
}

/**
 * 分类目录列表，绝不抛异常。
 * @returns {{valid: string[], invalid: Array<{path:string, reason:string}>}}
 */
export function classifyRoots(list) {
  const valid = []
  const invalid = []
  const seen = new Set()
  for (const raw of list || []) {
    const p = normalizeRoot(raw)
    if (!p) continue
    const k = p.toLowerCase()
    if (seen.has(k)) continue
    seen.add(k)
    if (isUsableDir(p)) {
      valid.push(p)
    } else {
      let reason = 'missing'
      try {
        if (existsSync(p)) reason = statSync(p).isDirectory() ? 'unreadable' : 'not-a-directory'
      } catch {
        reason = 'unreadable'
      }
      invalid.push({ path: p, reason })
    }
  }
  return { valid, invalid }
}
