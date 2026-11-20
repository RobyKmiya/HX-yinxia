// 音匣 · 剪辑工程（M5.2）：把编辑轨存下来，下次接着编
//
// 存库用于「本机继续编辑」，另外支持导出成 .yxproj（纯 JSON）用于备份/换机，
// 所以两条路的字段要保持一致：{ name, track, segments, opts, total }。
import { nowIso } from './db.mjs'

export const PROJECT_EXT = 'yxproj'

export function normalizeSegments(segments) {
  return (Array.isArray(segments) ? segments : [])
    .map((s) => ({
      path: String(s?.path || ''),
      title: String(s?.title || ''),
      start: Math.max(0, Number(s?.start) || 0),
      end: Math.max(0, Number(s?.end) || 0)
    }))
    .filter((s) => s.path && s.end - s.start > 0.01)
}

function totalOf(segments) {
  return segments.reduce((n, s) => n + (s.end - s.start), 0)
}

/** 存工程：传 id 就是更新，否则新建。返回落库后的完整工程 */
export function saveProject(db, input) {
  const segments = normalizeSegments(input.segments)
  if (!segments.length) throw new Error('编辑轨是空的，没什么可存的')
  const name = String(input.name || '').trim() || '未命名剪辑'
  const now = nowIso()
  const opts = input.opts || {}
  const payload = {
    name,
    trackPath: String(input.trackPath || segments[0].path),
    trackId: input.trackId != null ? Number(input.trackId) : null,
    trackTitle: String(input.trackTitle || segments[0].title || ''),
    segmentsJson: JSON.stringify(segments),
    optsJson: JSON.stringify(opts),
    total: totalOf(segments)
  }
  const id = Number(input.id) || 0
  if (id > 0) {
    const exists = db.prepare('SELECT id FROM clip_projects WHERE id=?').get(id)
    if (exists) {
      db.prepare(
        `UPDATE clip_projects SET name=?, track_id=?, track_path=?, track_title=?, segments_json=?, opts_json=?, total_s=?, updated_at=? WHERE id=?`
      ).run(payload.name, payload.trackId, payload.trackPath, payload.trackTitle, payload.segmentsJson, payload.optsJson, payload.total, now, id)
      return loadProject(db, id)
    }
  }
  const info = db.prepare(
    `INSERT INTO clip_projects (name, track_id, track_path, track_title, segments_json, opts_json, total_s, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(payload.name, payload.trackId, payload.trackPath, payload.trackTitle, payload.segmentsJson, payload.optsJson, payload.total, now, now)
  return loadProject(db, Number(info.lastInsertRowid))
}

function rowToProject(r) {
  let segments = []
  let opts = {}
  try {
    segments = normalizeSegments(JSON.parse(r.segments_json || '[]'))
  } catch {}
  try {
    opts = JSON.parse(r.opts_json || '{}')
  } catch {}
  return {
    id: r.id,
    name: r.name,
    trackId: r.track_id,
    trackPath: r.track_path,
    trackTitle: r.track_title,
    segments,
    segCount: segments.length,
    total: r.total_s,
    opts,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

export function listProjects(db, { limit = 100 } = {}) {
  // 同一毫秒内保存的两个工程 updated_at 会打平，必须用 id 做次级排序，
  // 否则列表顺序不稳定（实测会「新建的排在后面」）。
  const rows = db.prepare('SELECT * FROM clip_projects ORDER BY updated_at DESC, id DESC LIMIT ?').all(limit)
  return rows.map(rowToProject)
}

export function loadProject(db, id) {
  const r = db.prepare('SELECT * FROM clip_projects WHERE id=?').get(Number(id))
  return r ? rowToProject(r) : null
}

export function deleteProject(db, id) {
  return db.prepare('DELETE FROM clip_projects WHERE id=?').run(Number(id)).changes > 0
}

/** 导出成 .yxproj 的 JSON 文本（字段与库里一致，换机能读懂） */
export function buildProjectFile(project) {
  return JSON.stringify(
    {
      app: 'yinxia',
      kind: 'clip-project',
      version: 1,
      name: project.name,
      track: { path: project.trackPath, title: project.trackTitle, id: project.trackId },
      segments: project.segments,
      opts: project.opts || {},
      total: project.total,
      exportedAt: nowIso()
    },
    null,
    2
  )
}

/** 从 .yxproj 文本还原成「可存库」的输入对象 */
export function parseProjectFile(text) {
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('不是合法的工程文件（JSON 解析失败）')
  }
  if (!raw || raw.kind !== 'clip-project') throw new Error('不是音匣剪辑工程文件')
  const segments = normalizeSegments(raw.segments)
  if (!segments.length) throw new Error('工程里没有可用片段')
  return {
    name: String(raw.name || '导入的工程'),
    trackPath: raw.track?.path || segments[0].path,
    trackId: raw.track?.id ?? null,
    trackTitle: raw.track?.title || segments[0].title || '',
    segments,
    opts: raw.opts || {}
  }
}
