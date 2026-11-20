// 音匣 · 扫描器元数据回归（重点：非标量标签不得拖垮整行）
// 用法：node scripts/test-scanner.mjs
// 背景：music-metadata v11 的 common.genre 是 string[]，旧版直接绑 SQLite 会抛
// "SQLite3 can only bind numbers, strings, bigints, buffers, and null"，
// 被 catch 兜成文件名行 → 时长/采样率/位深/艺人/专辑整条丢失。
import { mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb } from '../src/main/core/db.mjs'
import { buildTrackRow, buildFallbackRow, toScalar, UPSERT_SQL } from '../src/main/core/scanner.mjs'

const ok = (c, m) => {
  console.log(c ? 'PASS' : 'FAIL', m)
  if (!c) process.exitCode = 1
}

// 1) 标量净化
ok(toScalar(['Rock', 'Pop']) === 'Rock, Pop', "toScalar 数组 → 'Rock, Pop'")
ok(toScalar(660211208n) === 660211208, 'toScalar BigInt → Number')
ok(toScalar({ a: 1 }) === null, 'toScalar 对象 → null')
ok(toScalar(undefined) === null && toScalar(null) === null, 'toScalar 空值 → null')
ok(toScalar('万能青年旅店') === '万能青年旅店', 'toScalar 字符串原样')
ok(toScalar([]) === null, 'toScalar 空数组 → null')

// 2) 数组 genre 的行可以直接入库
const dir = mkdtempSync(join(tmpdir(), 'yx-scan-'))
{
  const db = openDb(dir)
  const fakeFile = join(dir, '01.测试.dsf')
  writeFileSync(fakeFile, Buffer.alloc(64))
  const row = buildFallbackRow(fakeFile)
  row.genre = ['Rock', 'Post-Rock']
  row.duration = 12.5
  for (const k of Object.keys(row)) row[k] = toScalar(row[k])
  let threw = null
  try {
    db.prepare(UPSERT_SQL).run(row)
  } catch (e) {
    threw = e.message
  }
  ok(!threw, `数组 genre 入库不再抛错${threw ? '：' + threw : ''}`)
  const saved = db.prepare('SELECT genre, duration_s FROM tracks WHERE path=?').get(row.path)
  ok(saved && saved.genre === 'Rock, Post-Rock', `入库 genre='${saved && saved.genre}'`)
  ok(saved && saved.duration_s === 12.5, `入库 duration=${saved && saved.duration_s}`)
  db.close()
}
rmSync(dir, { recursive: true, force: true })

// 3) 真实 DSD 集成（文件不存在则跳过）
const REAL = 'E:/Music/永恒摇滚/万能青年旅店 DELUXE DSD REMASTERED DSF分轨/01.狗尿馆.dsf'
if (existsSync(REAL)) {
  const row = await buildTrackRow(REAL, null)
  ok(row.title === '狗尿馆', `真实 DSD 标题取自标签：${row.title}`)
  ok(row.artist === '万能青年旅店', `艺人：${row.artist}`)
  ok(typeof row.genre === 'string', `genre 已净化为字符串：${row.genre}`)
  ok(row.duration > 100 && row.duration < 130, `时长 ${row.duration && row.duration.toFixed(2)}s`)
  ok(row.sampleRate === 5644800, `采样率 ${row.sampleRate}`)
  ok(row.bitDepth === 1, `位深 ${row.bitDepth}`)
  ok(row.trackNo === 1, `曲号 ${row.trackNo}`)
  const d = mkdtempSync(join(tmpdir(), 'yx-scan2-'))
  const db = openDb(d)
  let threw = null
  try {
    db.prepare(UPSERT_SQL).run(row)
  } catch (e) {
    threw = e.message
  }
  ok(!threw, `真实 DSD 整行入库${threw ? '失败：' + threw : '成功'}`)
  const saved = db.prepare('SELECT title, duration_s, sample_rate FROM tracks LIMIT 1').get()
  ok(saved && saved.duration_s > 100, `库里时长 ${saved && saved.duration_s}`)
  db.close()
  rmSync(d, { recursive: true, force: true })
} else {
  console.log('SKIP 真实 DSD 文件不在（' + REAL + '）')
}

console.log(process.exitCode ? 'SCANNER REGRESSION FAIL' : 'SCANNER REGRESSION PASS')
