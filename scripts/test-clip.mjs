// 音匣 · 剪辑台回归（真解真导，不 mock）
// 用法：node scripts/test-clip.mjs
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { parseFile } from 'music-metadata'
import { buildClipArgs, clipOutputPath, decodeRange, exportClip, PREVIEW_LIMIT_SEC } from '../src/main/core/clip.mjs'

const ok = (c, m) => {
  console.log(c ? 'PASS' : 'FAIL', m)
  if (!c) process.exitCode = 1
}
const FF = 'D:/DSH/yinxia/node_modules/ffmpeg-static/ffmpeg.exe'
const DSD = 'E:/Music/永恒摇滚/万能青年旅店 DELUXE DSD REMASTERED DSF分轨/01.狗尿馆.dsf'
const OUT = 'D:/DSH/yinxia/.smoke/clip-out'

// ---- 1. 参数构造 ----
{
  const a = buildClipArgs({ input: 'in.dsf', output: 'o.flac', format: 'flac', start: 30, end: 40, bitDepth: 24, fadeIn: 1, fadeOut: 2 })
  const si = a.indexOf('-ss'), ii = a.indexOf('-i'), ti = a.indexOf('-t')
  ok(si >= 0 && si < ii, `-ss 在 -i 之前（${si} < ${ii}）`)
  ok(a[si + 1] === '30' && a[ti + 1] === '10', `-ss 30 / -t 10（时长 ${a[ti + 1]}）`)
  const af = a[a.indexOf('-af') + 1]
  ok(/afade=t=in:st=0:d=1\.000/.test(af) && /afade=t=out:st=8\.000:d=2\.000/.test(af), `淡入淡出：${af}`)
  const b = buildClipArgs({ input: 'in.flac', output: 'o.mp3', format: 'mp3', start: 0, end: 5, bitrate: 320 })
  ok(b.includes('320k') && !b.includes('-af'), '无淡化时不带 -af，MP3 带 320k')
  const c = buildClipArgs({ input: 'in.dsf', output: 'o.wav', format: 'wav', start: 1, end: 3, bitDepth: 24 })
  ok(c.includes('pcm_s24le'), 'WAV 24bit')
  // 淡化秒数不得超过半长
  const d = buildClipArgs({ input: 'x', output: 'y.flac', format: 'flac', start: 0, end: 2, bitDepth: 16, fadeIn: 5, fadeOut: 5 })
  const af2 = d[d.indexOf('-af') + 1]
  ok(/d=1\.000/.test(af2), `超长淡化被夹到半长：${af2}`)
}

// ---- 2. 命名 ----
{
  const existSet = new Set(['E:/m/a_剪辑1.flac'])
  const p1 = clipOutputPath('E:/m/a.dsf', 'flac', null, { existCheck: (p) => existSet.has(p.replace(/\\/g, '/')) })
  ok(p1.endsWith('a_剪辑2.flac'), `避让已有文件 → ${p1.split(/[\\/]/).pop()}`)
  const p2 = clipOutputPath('E:/m/b.mp3', 'mp3', null, { existCheck: () => false })
  ok(p2.endsWith('b_剪辑1.mp3'), `首个小样 → ${p2.split(/[\\/]/).pop()}`)
}

// ---- 3. 试听解码 ----
if (existsSync(FF) && existsSync(DSD)) {
  const t0 = Date.now()
  const r = await decodeRange(FF, DSD, { start: 30, end: 40, rate: 48000 })
  const ms = Date.now() - t0
  ok(r.ok, `试听解码成功${r.ok ? '' : '：' + r.error}`)
  if (r.ok) {
    ok(Math.abs(r.frames - 48000 * 10) < 2000, `帧数 ${r.frames}（应≈480000，误差<2000）`)
    ok(r.data.length === r.frames * 8, `字节数 ${r.data.length} = frames×8`)
    ok(Math.abs(r.duration - 10) < 0.05, `时长 ${r.duration.toFixed(3)}s`)
    // 能量检查：不是静音、也不是削顶
    const f = new Float32Array(r.data.buffer, r.data.byteOffset, r.frames * 2)
    let peak = 0, sum = 0
    for (let i = 0; i < f.length; i++) { const a = Math.abs(f[i]); if (a > peak) peak = a; sum += a * a }
    const rms = Math.sqrt(sum / f.length)
    ok(peak > 0.05 && peak <= 1.001, `峰值 ${peak.toFixed(3)}（有声音且不削顶）`)
    ok(rms > 0.005, `RMS ${rms.toFixed(4)}`)
    console.log(`INFO 10 秒选区解码耗时 ${ms}ms`)
  }
  // 超长选区被夹到上限
  const big = await decodeRange(FF, DSD, { start: 0, end: 9999, rate: 8000 })
  ok(big.ok && big.duration <= PREVIEW_LIMIT_SEC + 1, `超长选区夹到 ${big.duration?.toFixed(0)}s（上限 ${PREVIEW_LIMIT_SEC}s）`)

  // ---- 4. 导出 ----
  if (existsSync(OUT)) rmSync(OUT, { recursive: true, force: true })
  const dir = mkdtempSync(OUT)
  const outPath = clipOutputPath(DSD, 'flac', dir, { existCheck: () => false })
  const prog = []
  const e = await exportClip(FF, {
    input: DSD, output: outPath, format: 'flac', start: 30, end: 40,
    bitDepth: 24, sampleRate: 48000, fadeIn: 0.5, fadeOut: 1, withCover: true
  }, { onProgress: (p) => prog.push(p) })
  ok(e.ok, `导出成功${e.ok ? '' : '：' + e.error}`)
  if (e.ok) {
    const m = await parseFile(outPath, { duration: true })
    ok(Math.abs(m.format.duration - 10) < 0.15, `导出时长 ${m.format.duration.toFixed(2)}s（应 10）`)
    ok(m.format.bitsPerSample === 24, `位深 ${m.format.bitsPerSample}`)
    ok(m.common.title?.includes('狗尿馆'), `元数据保留：${m.common.title}`)
    ok((m.common.picture?.length || 0) > 0, '封面保留')
    ok(prog.length > 0 && prog[prog.length - 1] === 1, `进度上报 ${prog.length} 次`)
    // 淡入验证：首 0.2s 的能量应明显小于中段
    const r2 = await decodeRange(FF, outPath, { start: 0, end: 0.2, rate: 8000 })
    const r3 = await decodeRange(FF, outPath, { start: 4.5, end: 4.7, rate: 8000 })
    const rmsOf = (x) => {
      const f = new Float32Array(x.data.buffer, x.data.byteOffset, x.frames * 2)
      let s = 0
      for (let i = 0; i < f.length; i++) s += f[i] * f[i]
      return Math.sqrt(s / f.length)
    }
    const head = rmsOf(r2), mid = rmsOf(r3)
    ok(head < mid * 0.5, `淡入生效：首200ms RMS ${head.toFixed(4)} vs 中段 ${mid.toFixed(4)}`)
    ok(statSync(outPath).size > 10000, `文件体积 ${(statSync(outPath).size / 1024).toFixed(0)}KB`)
  }
  rmSync(dir, { recursive: true, force: true })
} else {
  console.log('SKIP 真解/真导（源文件或 ffmpeg 不在）')
}

console.log(process.exitCode ? 'CLIP REGRESSION FAIL' : 'CLIP REGRESSION PASS')
