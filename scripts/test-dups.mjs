// 音匣 · 重复检测 + 统计聚合回归（真库真删，不 mock）
// 用法：node scripts/test-dups.mjs
import { mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { openDb } from '../src/main/core/db.mjs'
import { scanFolders } from '../src/main/core/scanner.mjs'
import { scanDuplicates, resolveDuplicates } from '../src/main/core/dups.mjs'
import { aggregateReport } from '../src/main/core/stats-report.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const ff = join(root, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe')
const ok = (c, m) => {
  if (c) console.log('PASS:', m)
  else {
    console.error('FAIL:', m)
    process.exitCode = 1
  }
}

const work = mkdtempSync(join(root, '.smoke', 'dup-'))
const s1 = join(work, 's1')
const s2 = join(work, 's2')
for (const d of [s1, s2]) mkdirSync(d, { recursive: true })

// 曲目 A：两个"同一首歌"（同标题/艺人/时长，不同文件），曲目 B：唯一
const mk = (dir, name, freq) => spawnSync(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=10`, join(dir, name)], { stdio: 'ignore' })
mk(s1, '重复测试 - 同一首歌.wav', 440)
mk(s2, '重复测试 - 同一首歌.wav', 440) // 时长完全一致
mk(s1, '唯一曲目 - 孤本.wav', 550)

const db = openDb(join(work, 'db'))
await scanFolders(db, [s1, s2], join(work, 'covers'), () => {})
ok(db.prepare('SELECT COUNT(*) n FROM tracks').get().n === 3, '三行入库')

// 1) 扫描重复：一组两行，keep 推荐排序合理
const groups = scanDuplicates(db)
ok(groups.length === 1, `识别出 1 组重复（实际 ${groups.length}）`)
const g = groups[0]
ok(g.rows.length === 2 && g.keep === g.rows[0].id, 'keep 指向推荐保留行')
const other = g.rows[1].id

// 2) 被移除行带用户数据 → 合并进保留行
db.prepare('UPDATE tracks SET rating=8, favorite=1, play_count=5 WHERE id=?').run(other)
const r1 = resolveDuplicates(db, g.keep, [other], { merge: true })
ok(r1.removed === 1, '合并移除 1 行')
const keep = db.prepare('SELECT rating, favorite, play_count FROM tracks WHERE id=?').get(g.keep)
ok(keep.rating >= 8 && keep.favorite >= 1, `用户数据并入保留行（rating=${keep.rating} fav=${keep.favorite} plays=${keep.playCount}）`)
ok(scanDuplicates(db).length === 0, '处理后重复组消失')

// 3) 统计聚合
db.prepare('INSERT INTO play_history(track_id, played_at, played_ms, completed) VALUES(?,?,?,1)')
  .run(g.keep, new Date().toISOString(), 240000)
db.prepare('INSERT INTO play_history(track_id, played_at, played_ms, completed) VALUES(?,?,?,1)')
  .run(g.keep, new Date().toISOString(), 120000)
const rep = aggregateReport(db)
ok(rep.overview.tracks >= 2, `报告曲目数 ${rep.overview.tracks}`)
ok(rep.overview.sessions >= 2, `播放历史聚合（sessions=${rep.overview.sessions}）`)
ok(rep.monthly.length === 12, '月度序列补齐 12 个月')
ok(rep.topTracks.some((x) => x.id === g.keep), 'Top 曲目包含保留行')
ok(rep.formats.some((f) => f.format === 'WAV'), '格式分布含 WAV')

try {
  rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 })
} catch {} // ffmpeg 句柄残留不阻塞结果判定
console.log(process.exitCode ? 'DUPS/STATS REGRESSION FAIL' : 'DUPS/STATS REGRESSION PASS')
