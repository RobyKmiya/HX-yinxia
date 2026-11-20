// 一次性验证脚本：迁移框架三场景实测（不入仓）
import { mkdtempSync, copyFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { openDb, migrate, MIGRATIONS, SCHEMA_VERSION } from '../src/main/core/db.mjs'

const ok = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) process.exitCode = 1 }
const root = mkdtempSync(join(tmpdir(), 'yx-mig-'))

// A. 全新空库
{
  const dir = join(root, 'fresh')
  const db = openDb(dir)
  ok(db.pragma('user_version', { simple: true }) === SCHEMA_VERSION, `A 空库认领为 v${SCHEMA_VERSION}`)
  const t = db.prepare("SELECT count(*) c FROM sqlite_master WHERE type='table'").get().c
  ok(t >= 7, `A 建表 ${t} 张`)
  db.close()
}

// B. 历史库副本（M0–M4，user_version=0，有真实数据）
const realDir = 'C:/Users/Administrator/AppData/Local/音匣/data/library-backup-20261120'
const dirB = join(root, 'legacy')
if (!existsSync(realDir)) {
  console.log(`SKIP B/D/E：历史库快照不存在（${realDir}）`)
} else {
  const { mkdirSync } = await import('node:fs')
  mkdirSync(dirB, { recursive: true })
  for (const f of readdirSync(realDir)) copyFileSync(join(realDir, f), join(dirB, f))
  const before = (() => {
    const raw = new Database(join(dirB, 'library.db'), { readonly: true })
    const n = raw.prepare('SELECT count(*) c FROM tracks').get().c
    raw.close()
    return n
  })()
  const db = openDb(dirB)
  const after = db.prepare('SELECT count(*) c FROM tracks').get().c
  ok(db.pragma('user_version', { simple: true }) === SCHEMA_VERSION, 'B 历史库认领为 v' + SCHEMA_VERSION + '（未重复建表报错）')
  ok(before === after && after > 0, `B 数据零丢失 tracks ${before} → ${after}`)
  ok(db.prepare('SELECT count(*) c FROM play_history').get().c > 0, 'B play_history 仍在')

  // C. 幂等：同版本再迁移一次不应有任何动作
  const r0 = migrate(db)
  ok(r0.applied.length === 0, 'C 同版本重复调用无副作用')

  // D. 在同一库上跑一条假的 v2 迁移
  const nextV = SCHEMA_VERSION + 1
  MIGRATIONS.push({ to: nextV, up: (d) => d.exec('ALTER TABLE tracks ADD COLUMN label TEXT') })
  const r = migrate(db)
  ok(r.applied.join(',') === String(nextV), `D 执行迁移 to=${r.applied.join(',')}`)
  ok(db.pragma('user_version', { simple: true }) === nextV, `D user_version=${nextV}`)
  ok(!!r.backup && existsSync(r.backup), `D 迁移前落快照 ${r.backup ? r.backup.split(/[\\/]/).pop() : 'null'}`)
  const cols = db.prepare('PRAGMA table_info(tracks)').all().map((c) => c.name)
  ok(cols.includes('label'), 'D 新列已加')
  ok(db.prepare('SELECT count(*) c FROM tracks').get().c === after, 'D 迁移后数据完好')

  // E. 降级保护：库里版本 > 程序支持，再次打开必须拒绝而不是硬跑
  let threw = false
  try { migrate(db) } catch { threw = true }
  ok(threw, 'E 高版本库拒绝打开（防降级损坏）')
  db.close()
}

console.log('临时目录：', root)
if (!process.exitCode) rmSync(root, { recursive: true, force: true })
