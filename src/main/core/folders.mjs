// 音匣 · 本地文件夹管理（0.5.0）
// 曲库以「文件夹」为第一等公民：根目录列表 + 每根下的子目录分组 + 单目录重扫/移除。
// 全部只读文件系统元信息，删除操作只删曲库记录（不删用户文件）。
import { existsSync, statSync } from 'node:fs'
import { basename, dirname, normalize } from 'node:path'
import { scanFolders } from './scanner.mjs'

/** 与 scanner 保持一致的路径比较键（统一反斜杠 + 小写） */
function key(p) {
  return String(p || '').replace(/\//g, '\\').toLowerCase()
}

/** 该根目录下的曲目统计（SQL 前缀匹配，避免 LIKE 转义坑） */
function statsUnder(db, root) {
  const r = db.prepare(
    `SELECT COUNT(*) AS n,
            SUM(CASE WHEN missing=1 THEN 1 ELSE 0 END) AS miss,
            SUM(CASE WHEN cover_path IS NULL OR cover_path='' THEN 1 ELSE 0 END) AS nocover,
            SUM(COALESCE(filesize,0)) AS bytes
     FROM tracks
     WHERE lower(substr(replace(path,'/','\\'),1,length(?)))=lower(?)`
  ).get(root, root)
  return {
    trackCount: r.n || 0,
    missingCount: r.miss || 0,
    noCoverCount: r.nocover || 0,
    bytes: r.bytes || 0
  }
}

/**
 * 根目录列表：设置里的 folders ∪ folders 表，附带存在性与统计。
 * @returns {Array<{path:string,name:string,exists:boolean,trackCount:number,missingCount:number,noCoverCount:number,bytes:number}>}
 */
export function listFolderRoots(db, settings) {
  const fromSettings = Array.isArray(settings?.folders) ? settings.folders : []
  const fromDb = db.prepare('SELECT path FROM folders').all().map((r) => r.path)
  const all = []
  const seen = new Set()
  for (const raw of [...fromSettings, ...fromDb]) {
    if (!raw) continue
    const p = normalize(String(raw))
    const k = key(p)
    if (seen.has(k)) continue
    seen.add(k)
    const exists = existsSync(p)
    all.push({
      path: p,
      name: basename(p) || p,
      parent: dirname(p),
      exists,
      ...statsUnder(db, p)
    })
  }
  return all
}

/**
 * 根目录下的子目录分组（用于左栏文件夹树）。
 * 只按曲目路径的第一层子目录聚合；直接放在根下的曲目归入 root 自身。
 */
export function folderTree(db, root, { maxGroups = 400 } = {}) {
  const rows = db.prepare(
    `SELECT path, COALESCE(cover_path,'') AS cover FROM tracks
     WHERE lower(substr(replace(path,'/','\\'),1,length(?)))=lower(?) AND missing=0`
  ).all(root, root)
  const rootLower = key(root)
  const groups = new Map()
  for (const r of rows) {
    // 保留原始大小写：只用小写形态比对前缀，切片仍取原串
    const norm = String(r.path).replace(/\//g, '\\')
    const rel = norm.toLowerCase().startsWith(rootLower) ? norm.slice(root.length).replace(/^\\+/, '') : norm
    const seg = rel.includes('\\') ? rel.split('\\')[0] : ''
    const name = seg || '（根目录）'
    if (!groups.has(name)) groups.set(name, { name, path: seg ? join2(root, seg) : root, count: 0, cover: '' })
    const g = groups.get(name)
    g.count++
    if (!g.cover && r.cover) g.cover = r.cover
  }
  return [...groups.values()]
    .sort((a, b) => (a.name === '（根目录）' ? -1 : b.name === '（根目录）' ? 1 : a.name.localeCompare(b.name, 'zh')))
    .slice(0, maxGroups)
}

function join2(root, seg) {
  const r = String(root).replace(/[\\/]+$/, '')
  return `${r}\\${seg}`
}

/** 单目录重扫（只扫这一根，其他根不动） */
export async function rescanRoot(db, root, coversDir, onProgress) {
  if (!existsSync(root)) return { error: 'not-exists', folder: root }
  return scanFolders(db, [root], coversDir, onProgress)
}

/**
 * 移除根目录。
 * @param {{purgeTracks?:boolean}} opts purgeTracks=true 时同时删掉该根下的曲库记录（不动磁盘文件）
 */
export function removeFolderRoot(db, dataDir, settings, root, opts = {}) {
  const { purgeTracks = false } = opts
  const k = key(root)
  settings.folders = (settings.folders || []).filter((f) => key(f) !== k)
  db.prepare('DELETE FROM folders WHERE lower(replace(path,\'/\',\'\\\'))=?').run(k)
  let removedTracks = 0
  if (purgeTracks) {
    const info = db.prepare(
      `DELETE FROM tracks WHERE lower(substr(replace(path,'/','\\'),1,length(?)))=lower(?)`
    ).run(root, root)
    removedTracks = info.changes || 0
  }
  return { removedTracks, folder: root }
}

/** 目录是否存在且是目录（供 UI 标灰） */
export function dirState(p) {
  try {
    if (!existsSync(p)) return 'missing'
    return statSync(p).isDirectory() ? 'ok' : 'file'
  } catch {
    return 'error'
  }
}
