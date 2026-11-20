// 波形性能评估：不同长度/格式的峰值提取耗时（决定 UI 是「开箱即用」还是「转圈」）
import { computePeaks } from '../src/main/core/waveform.mjs'
import { probeDuration } from '../src/main/core/media.mjs'
import { statSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const FF = 'D:/DSH/yinxia/node_modules/ffmpeg-static/ffmpeg.exe'
const DSD_DIR = 'E:/Music/永恒摇滚/万能青年旅店 DELUXE DSD REMASTERED DSF分轨'
const M1 = 'D:/DSH/yinxia/.smoke/samples-m1'

const targets = []
if (existsSync(DSD_DIR)) {
  for (const f of readdirSync(DSD_DIR).filter((x) => x.endsWith('.dsf')).sort()) {
    const p = join(DSD_DIR, f)
    targets.push({ name: f, path: p, size: statSync(p).size })
  }
}
for (const f of ['音匣M1试音团 - 潮汐线.tta', '音匣M1试音团 - 云端慢板.flac']) {
  const p = join(M1, f)
  if (existsSync(p)) targets.push({ name: f, path: p, size: statSync(p).size })
}

console.log('文件'.padEnd(30), '体积MB'.padStart(7), '时长'.padStart(8), '峰值提取'.padStart(9), '点数'.padStart(6), '内存峰值')
const rows = []
for (const t of targets) {
  const dur = await probeDuration(FF, t.path)
  const r = await computePeaks(FF, t.path, { buckets: 1600, durationSec: dur })
  rows.push({ ...t, dur, ms: r.ms, pts: r.peaks.length })
  console.log(
    t.name.slice(0, 28).padEnd(30),
    (t.size / 1048576).toFixed(1).padStart(7),
    (dur ? dur.toFixed(0) + 's' : '-').padStart(8),
    (r.ms + 'ms').padStart(9),
    String(r.peaks.length).padStart(6),
    (r.peaks.length * 4 / 1024).toFixed(1) + 'KB'
  )
}
const avg = rows.reduce((a, r) => a + r.ms / (r.dur || 1), 0) / rows.length
console.log(`\n平均 ${avg.toFixed(1)} ms/秒音频（1600 点）`)
for (const b of [800, 1600, 4000]) {
  const t = rows[0]
  const r = await computePeaks(FF, t.path, { buckets: b, durationSec: t.dur })
  console.log(`点密度 ${String(b).padStart(4)} → ${t.name.slice(0, 12)} : ${r.ms}ms`)
}
