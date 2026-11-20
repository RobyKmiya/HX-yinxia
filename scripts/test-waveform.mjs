// 音匣 · 波形峰值回归
// 用法：node scripts/test-waveform.mjs
import { computePeaks } from '../src/main/core/waveform.mjs'
import { existsSync } from 'node:fs'

const ok = (c, m) => {
  console.log(c ? 'PASS' : 'FAIL', m)
  if (!c) process.exitCode = 1
}
const FF = 'D:/DSH/yinxia/node_modules/ffmpeg-static/ffmpeg.exe'
const SHORT = 'D:/DSH/yinxia/.smoke/samples-m1/音匣M1试音团 - 潮汐线.tta'
const DSD = 'E:/Music/永恒摇滚/万能青年旅店 DELUXE DSD REMASTERED DSF分轨/01.狗尿馆.dsf'

const sane = (p) => p.peaks.length > 0 && p.peaks.every((v) => v >= 0 && v <= 1)

if (!existsSync(FF)) {
  console.log('SKIP ffmpeg 不在')
} else {
  // 1) 短文件 + 已知时长（流式分桶路径）
  if (existsSync(SHORT)) {
    const p = await computePeaks(FF, SHORT, { buckets: 800, durationSec: 5 })
    ok(p.peaks.length === 800, `短文件点数 ${p.peaks.length}（应 800）`)
    ok(Math.abs(p.duration - 5) < 0.5, `时长 ${p.duration.toFixed(2)}s（应≈5）`)
    ok(sane(p), '峰值全在 0..1')
    ok(Math.max(...p.peaks) > 0.9, `归一化后最大值 ${Math.max(...p.peaks)}（应≈1）`)
    ok(p.ms < 3000, `耗时 ${p.ms}ms`)
  } else console.log('SKIP 短样本不在')

  // 2) 未知时长（先攒后分桶路径）—— 结果应和已知时长基本一致
  if (existsSync(SHORT)) {
    const a = await computePeaks(FF, SHORT, { buckets: 400 })
    const b = await computePeaks(FF, SHORT, { buckets: 400, durationSec: 5 })
    ok(a.peaks.length === 400 && b.peaks.length === 400, '两条路径点数一致')
    const diff = a.peaks.reduce((s, v, i) => s + Math.abs(v - b.peaks[i]), 0) / 400
    ok(diff < 0.12, `未知时长与已知时长平均差 ${diff.toFixed(3)}（<0.12 可接受）`)
  }

  // 3) DSD 真实曲目（重采样 + 1bit 解码）
  if (existsSync(DSD)) {
    const p = await computePeaks(FF, DSD, { buckets: 1600, durationSec: 117 })
    ok(p.peaks.length === 1600, `DSD 点数 ${p.peaks.length}`)
    ok(Math.abs(p.duration - 117) < 1, `DSD 时长 ${p.duration.toFixed(1)}s（应≈117）`)
    ok(sane(p), 'DSD 峰值 0..1')
    const nonzero = p.peaks.filter((v) => v > 0.02).length
    ok(nonzero > p.peaks.length * 0.6, `有内容的桶占比 ${((nonzero / p.peaks.length) * 100).toFixed(0)}%`)
    console.log(`INFO DSD 1600 点耗时 ${p.ms}ms（约 ${(p.ms / 117).toFixed(1)}ms/秒音频）`)
  } else console.log('SKIP DSD 文件不在')

  // 4) 失败路径
  const bad = await computePeaks(FF, 'D:/nope/none.dsf', { buckets: 100 })
  ok(bad.peaks.length === 0 && !!bad.error, `不存在文件报错：${bad.error}`)
}

console.log(process.exitCode ? 'WAVEFORM REGRESSION FAIL' : 'WAVEFORM REGRESSION PASS')
