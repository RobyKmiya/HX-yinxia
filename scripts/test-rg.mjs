// 音匣 · ReplayGain 扫描回归（真实 ffmpeg ebur128，不 mock）
// 用法：node scripts/test-rg.mjs
import { mkdtempSync, rmSync, mkdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb } from '../src/main/core/db.mjs'
import { collectAudioFiles } from '../src/main/core/scanner.mjs'
import { measureLoudness, scanReplayGain } from '../src/main/core/rg.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const ff = join(root, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe')
const ok = (c, m) => {
  if (c) console.log('PASS:', m)
  else {
    console.error('FAIL:', m)
    process.exitCode = 1
  }
}

const work = mkdtempSync(join(root, '.smoke', 'rg-'))
const samples = join(work, 's')
rmSync(samples, { force: true, recursive: true })
const { spawnSync } = await import('node:child_process')
mkdirSync(samples, { recursive: true })
const g1 = spawnSync(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-af', 'volume=0.1', join(samples, 'loud.wav')], { encoding: 'utf8' })
const g2 = spawnSync(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=4', '-af', 'volume=0.02', join(samples, 'quiet.wav')], { encoding: 'utf8' })
ok(g1.status === 0 && existsSync(join(samples, 'loud.wav')), '样本生成 loud.wav（status=' + g1.status + ' err=' + (g1.stderr || '').slice(-120) + '）')
ok(g2.status === 0 && existsSync(join(samples, 'quiet.wav')), '样本生成 quiet.wav（status=' + g2.status + '）')

// 1) 单文件测量：loud（0.1 正弦）应显著高于 quiet（0.02）
const mLoud = await measureLoudness(ff, join(samples, 'loud.wav'))
const mQuiet = await measureLoudness(ff, join(samples, 'quiet.wav'))
ok(!!mLoud && Number.isFinite(mLoud.i), 'ebur128 解析出 I（LUFS）：' + (mLoud && mLoud.i))
ok(!!mQuiet && Number.isFinite(mQuiet.i), 'quiet 曲目测量：' + (mQuiet && mQuiet.i))
if (mLoud && mQuiet) {
  ok(mQuiet.i < mLoud.i - 6, `响度差 ≥6dB（quiet ${mQuiet.i} < loud ${mLoud.i}）`)
}

// 2) 批量扫描入库：replay_gain = -18 - I，且 loud 的 RG 应比 quiet 更负
const db = openDb(join(work, 'db'))
const { autoPairLyrics } = await import('../src/main/core/lyrics.mjs')
const { scanFolders } = await import('../src/main/core/scanner.mjs')
await scanFolders(db, [samples], join(work, 'covers'), () => {})
let progressSeen = 0
const job = scanReplayGain(db, ff, null, () => progressSeen++)
await job.run()
const r = job.getResult()
ok(progressSeen >= 2, '进度回调触发')
ok(r.done === 2 && r.failed === 0, `批量扫描 done=2 failed=0（实际 ${r.done}/${r.failed}）`)
const rows = db.prepare('SELECT title, replay_gain FROM tracks ORDER BY title').all()
const loud = rows.find((x) => x.title.includes('loud'))
const quiet = rows.find((x) => x.title.includes('quiet'))
ok(loud && Number.isFinite(loud.replay_gain), 'replay_gain 入库（loud）: ' + (loud && loud.replay_gain))
if (loud && quiet) {
  ok(quiet.replay_gain > loud.replay_gain, 'quiet 的 RG 增益大于 loud（拉齐响度方向正确）')
  ok(loud.replay_gain >= -40 && loud.replay_gain <= 40, 'loud RG 在合理范围（-40~40）: ' + loud.replay_gain)
}

try {
  rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 })
} catch {} // 残留句柄（ffmpeg 退出延迟）不阻塞结果判定
console.log(process.exitCode ? 'RG REGRESSION FAIL' : 'RG REGRESSION PASS')
