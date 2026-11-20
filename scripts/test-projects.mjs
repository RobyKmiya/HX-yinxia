// 音匣 · 剪辑工程回归（真建库、真存真读、真往返）
// 用法：node scripts/test-projects.mjs
import { openDb, SCHEMA_VERSION } from '../src/main/core/db.mjs'
import {
  saveProject, listProjects, loadProject, deleteProject,
  buildProjectFile, parseProjectFile, normalizeSegments
} from '../src/main/core/projects.mjs'
import { mkdtempSync, rmSync } from 'node:fs'

const ok = (c, m) => {
  console.log(c ? 'PASS' : 'FAIL', m)
  if (!c) process.exitCode = 1
}

const dir = mkdtempSync('D:/DSH/yinxia/.smoke/proj-')
const db = openDb(dir)

// 1. 迁移到 v2，表存在
{
  ok(db.pragma('user_version', { simple: true }) === SCHEMA_VERSION, `库版本 v${SCHEMA_VERSION}`)
  const t = db.prepare("SELECT count(*) c FROM sqlite_master WHERE type='table' AND name='clip_projects'").get()
  ok(t.c === 1, 'clip_projects 表已建')
}

// 2. 新建 / 更新 / 列表 / 读取 / 删除
{
  const a = saveProject(db, {
    name: '狗尿馆 · 铃声',
    trackPath: 'E:/m/a.dsf',
    trackId: 7,
    trackTitle: '狗尿馆',
    segments: [
      { path: 'E:/m/a.dsf', title: '狗尿馆', start: 10, end: 40 },
      { path: 'E:/m/b.flac', title: '另一首', start: 5, end: 12 }
    ],
    opts: { format: 'mp3', bitrate: 320, fadeOut: 2 }
  })
  ok(a && a.id > 0, `新建工程 id=${a?.id}`)
  ok(a.segCount === 2 && Math.abs(a.total - 37) < 1e-9, `段数 ${a.segCount} / 总长 ${a.total}`)
  ok(a.opts.format === 'mp3' && a.opts.bitrate === 320, '导出参数随工程保存')

  // 更新同名工程
  const b = saveProject(db, {
    id: a.id,
    name: '狗尿馆 · 铃声 v2',
    trackPath: 'E:/m/a.dsf',
    segments: [{ path: 'E:/m/a.dsf', start: 10, end: 35 }],
    opts: { format: 'flac' }
  })
  ok(b.id === a.id, '带 id 保存是更新而不是新建')
  ok(b.name === '狗尿馆 · 铃声 v2' && b.segCount === 1, `更新后 ${b.name} / ${b.segCount} 段`)
  ok(b.updatedAt >= a.updatedAt, 'updated_at 被刷新')

  // 第二个工程
  const c = saveProject(db, { name: '串烧', trackPath: 'E:/m/a.dsf', segments: [{ path: 'E:/m/a.dsf', start: 0, end: 5 }] })
  const list = listProjects(db)
  ok(list.length === 2, `列表 ${list.length} 个`)
  ok(list[0].id === c.id, '按 updated_at 倒序（最新的在最前）')

  const got = loadProject(db, a.id)
  ok(got.name === '狗尿馆 · 铃声 v2' && got.segments[0].end === 35, '按 id 读回内容一致')

  ok(deleteProject(db, c.id) === true, '删除工程')
  ok(listProjects(db).length === 1, '删除后列表少一个')
}

// 3. 工程文件往返
{
  const p = listProjects(db)[0]
  const text = buildProjectFile(p)
  ok(/"kind": "clip-project"/.test(text), '导出文件带 kind 标记（防认错）')
  const back = parseProjectFile(text)
  ok(back.name === p.name, `往返后名字一致：${back.name}`)
  ok(back.segments.length === p.segments.length, '往返后片段数一致')
  ok(Math.abs(back.segments[0].end - p.segments[0].end) < 1e-9, '往返后时间一致')
  ok(back.opts.format === 'flac', '往返后参数一致')
}

// 4. 拒绝坏文件
{
  const bad = [
    ['不是 JSON', 'xxx{'],
    ['kind 不对', JSON.stringify({ kind: 'other', segments: [] })],
    ['没有片段', JSON.stringify({ kind: 'clip-project', segments: [] })]
  ]
  for (const [label, text] of bad) {
    let threw = false
    try {
      parseProjectFile(text)
    } catch {
      threw = true
    }
    ok(threw, `拒绝：${label}`)
  }
  let threw = false
  try {
    saveProject(db, { name: '空工程', segments: [] })
  } catch {
    threw = true
  }
  ok(threw, '空编辑轨不允许保存')
}

// 5. 片段净化
{
  const s = normalizeSegments([
    { path: 'a', start: 0, end: 10 },
    { path: 'b', start: 5, end: 5 }, // 零长
    { path: '', start: 0, end: 3 }, // 无路径
    { path: 'c', start: -5, end: 2 } // 负起点
  ])
  ok(s.length === 2, `净化后剩 ${s.length} 段`)
  ok(s[1].start === 0, '负起点被夹到 0')
}

db.close()
rmSync(dir, { recursive: true, force: true })
console.log(process.exitCode ? 'PROJECTS REGRESSION FAIL' : 'PROJECTS REGRESSION PASS')
