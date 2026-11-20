// 音匣 · 自定义排序视图（M2）：列+方向+过滤组合，命名保存
import { nowIso } from './db.mjs'

export function listViews(db) {
  return db.prepare('SELECT id, name, sort_json AS sort, filter_json AS filter FROM views ORDER BY id').all()
    .map((v) => ({ ...v, sort: JSON.parse(v.sort || 'null'), filter: JSON.parse(v.filter || 'null') }))
}

export function saveView(db, { name, sort, filter }) {
  const sortJson = JSON.stringify(sort || null)
  const filterJson = JSON.stringify(filter || {})
  db.prepare('INSERT INTO views(name, columns_json, sort_json, filter_json) VALUES(?,NULL,?,?) ON CONFLICT(name) DO UPDATE SET sort_json=excluded.sort_json, filter_json=excluded.filter_json')
    .run(name, sortJson, filterJson)
  return listViews(db)
}

export function deleteView(db, name) {
  db.prepare('DELETE FROM views WHERE name=?').run(name)
  return listViews(db)
}
