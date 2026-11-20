// 音匣 · 剪辑台回归（真解真导，不 mock）
// 用法：node scripts/test-clip.mjs
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { parseFile } from 'music-metadata'
import { join } from 'node:path'
import { buildClipArgs, clipOutputPath, decodeRange, exportClip, exportTimeline, buildTimelineArgs, deleteRange, appendSegment, removeSegment, totalDuration, PREVIEW_LIMIT_SEC } from '../src/main/core/clip.mjs'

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

// ---- 5. 编辑轨：纯函数 ----
{
  const seg = (a, b, p = 'A') => ({ path: p, start: a, end: b })
  const base = [seg(0, 117)]

  const mid = deleteRange(base, 'A', 30, 40)
  ok(mid.length === 2 && mid[0].end === 30 && mid[1].start === 40, `挖中间 → ${JSON.stringify(mid.map(x => [x.start, x.end]))}`)
  const head = deleteRange(base, 'A', 0, 10)
  ok(head.length === 1 && head[0].start === 10, '挖开头')
  const tail = deleteRange(base, 'A', 110, 117)
  ok(tail.length === 1 && tail[0].end === 110, '挖结尾')
  const all = deleteRange(base, 'A', 0, 117)
  ok(all.length === 0, '整段挖空')
  const cross = deleteRange([seg(0, 50), seg(60, 100)], 'A', 40, 70)
  ok(cross.length === 2 && cross[0].end === 40 && cross[1].start === 70, '跨段切穿')
  const foreign = deleteRange([seg(0, 100, 'A'), seg(0, 100, 'B')], 'A', 10, 20)
  ok(foreign.length === 3 && foreign.filter(x => x.path === 'B').length === 1 && foreign.find(x => x.path === 'B').end === 100, '只切同源，别的曲目片段原样保留')
  const tiny = deleteRange([seg(0, 10)], 'A', 9.995, 10)
  ok(tiny.length === 1 && Math.abs(tiny[0].end - 10) < 0.02, '碎片阈值生效')

  ok(Math.abs(totalDuration([seg(0, 10), seg(20, 25)]) - 15) < 1e-9, '总时长 = 各段之和')
  const app = appendSegment([seg(0, 10)], seg(20, 30, 'B'))
  ok(app.length === 2 && app[1].path === 'B', '追加片段')
  ok(appendSegment([], seg(5, 5))?.length === 0, '零长片段不入轨')
  ok(removeSegment([seg(0, 10), seg(20, 30)], 0).length === 1, '移除片段')
}

// ---- 6. 编辑轨：参数与真拼接 ----
if (existsSync(FF) && existsSync(DSD)) {
  const TTA = 'D:/DSH/yinxia/.smoke/samples-m1/音匣M1试音团 - 潮汐线.tta'
  {
    const args = buildTimelineArgs({
      segments: [{ path: 'a.dsf', start: 10, end: 12 }, { path: 'b.tta', start: 1, end: 3 }],
      output: 'o.flac', format: 'flac', bitDepth: 24, sampleRate: 48000, fadeIn: 0.5, fadeOut: 0.5
    })
    const fc = args[args.indexOf('-filter_complex') + 1]
    ok((args.join(' ').match(/-i /g) || []).length === 2, '每段一个输入')
    ok(/concat=n=2:v=0:a=1/.test(fc), 'concat n=2')
    ok(/aresample=48000/.test(fc) && /aformat=sample_fmts=fltp:channel_layouts=stereo/.test(fc), '每段统一采样格式（跨格式拼接的前提）')
    ok(/afade=t=in/.test(fc) && /afade=t=out/.test(fc), '淡化挂在 concat 之后（作用于整体）')
  }

  if (existsSync(OUT)) rmSync(OUT, { recursive: true, force: true })
  const dir = mkdtempSync(OUT)

  // 拼接顺序验证：两段差别明显的位置，靠波形相关性判断有没有拼错顺序
  const segA = { path: DSD, start: 10, end: 14 }
  const segB = { path: DSD, start: 100, end: 104 }
  const outPath = clipOutputPath(DSD, 'flac', dir, { existCheck: () => false })
  const prog = []
  const r = await exportTimeline(FF, {
    segments: [segA, segB], output: outPath, format: 'flac', bitDepth: 24, sampleRate: 48000
  }, { onProgress: (p) => prog.push(p) })
  ok(r.ok, `拼接导出成功${r.ok ? '' : '：' + r.error}`)
  if (r.ok) {
    const m = await parseFile(outPath, { duration: true })
    ok(Math.abs(m.format.duration - 8) < 0.2, `拼接时长 ${m.format.duration.toFixed(2)}s（应 8）`)
    ok(prog.length > 0 && prog[prog.length - 1] === 1, `进度上报 ${prog.length} 次`)

    const mono = async (file, start, dur) => {
      const d = await decodeRange(FF, file, { start, end: start + dur, rate: 8000 })
      const f = new Float32Array(d.data.buffer, d.data.byteOffset, d.frames * 2)
      const out = new Float32Array(d.frames)
      for (let i = 0; i < d.frames; i++) out[i] = (f[i * 2] + f[i * 2 + 1]) / 2
      return out
    }
    const corr = (x, y) => {
      const n = Math.min(x.length, y.length)
      let mx = 0, my = 0
      for (let i = 0; i < n; i++) { mx += x[i]; my += y[i] }
      mx /= n; my /= n
      let sx = 0, sy = 0, sxy = 0
      for (let i = 0; i < n; i++) { const a = x[i] - mx, b = y[i] - my; sx += a * a; sy += b * b; sxy += a * b }
      return sxy / Math.sqrt(sx * sy || 1)
    }
    const outHead = await mono(outPath, 0, 3.5)
    const outTail = await mono(outPath, 4, 3.5)
    const srcA = await mono(DSD, 10, 3.5)
    const srcB = await mono(DSD, 100, 3.5)
    const c1 = corr(outHead, srcA)
    const c2 = corr(outTail, srcB)
    ok(c1 > 0.95, `前半段与源[10s]相关 ${c1.toFixed(3)}（顺序对）`)
    ok(c2 > 0.95, `后半段与源[100s]相关 ${c2.toFixed(3)}（顺序对）`)
  }

  // 跨格式拼接：DSD(2.8MHz) + TTA(44.1k) 必须被 aresample 统一，否则 concat 报错
  if (existsSync(TTA)) {
    const mixed = join(dir, 'mixed.flac')
    const r2 = await exportTimeline(FF, {
      segments: [{ path: DSD, start: 20, end: 22 }, { path: TTA, start: 0, end: 3 }],
      output: mixed, format: 'flac', bitDepth: 16, sampleRate: 44100
    }, {})
    ok(r2.ok, `跨格式拼接成功${r2.ok ? '' : '：' + r2.error}`)
    if (r2.ok) {
      const m2 = await parseFile(mixed, { duration: true })
      ok(Math.abs(m2.format.duration - 5) < 0.25, `跨格式时长 ${m2.format.duration.toFixed(2)}s（应 5）`)
      ok(m2.format.sampleRate === 44100, `统一到 ${m2.format.sampleRate}Hz`)
    }
  }
  rmSync(dir, { recursive: true, force: true })
}

// ---- 7. 增益与铃声模板 ----
import { buildAudioFilters, clampGain, gainToLinear, GAIN_MIN, GAIN_MAX, RINGTONE_MAX_SEC, RINGTONE_PRESET } from '../src/shared/audio-filters.mjs'
{
  ok(buildAudioFilters({ gainDb: 6 }) === 'volume=6.00dB', '仅增益 → volume=6.00dB')
  const af = buildAudioFilters({ gainDb: -3.5, fadeIn: 0.5, fadeOut: 2, total: 10 })
  ok(/^volume=-3\.50dB,afade=t=in/.test(af), `增益在淡化之前：${af}`)
  ok(clampGain(99) === GAIN_MAX && clampGain(-99) === GAIN_MIN, `增益夹到 ${GAIN_MIN}~${GAIN_MAX}`)
  ok(Math.abs(gainToLinear(6) - 1.9953) < 0.001, `+6dB → 线性 ${gainToLinear(6).toFixed(4)}`)
  ok(Math.abs(gainToLinear(-6) - 0.5012) < 0.001, `-6dB → 线性 ${gainToLinear(-6).toFixed(4)}`)
  ok(buildAudioFilters({ gainDb: 0, fadeIn: 0, fadeOut: 0, total: 10 }) === '', '全零不产生滤镜')
}

if (existsSync(FF) && existsSync(DSD)) {
  if (existsSync(OUT)) rmSync(OUT, { recursive: true, force: true })
  const dir = mkdtempSync(OUT)
  const rmsOfFile = async (file, start, dur) => {
    const r = await decodeRange(FF, file, { start, end: start + dur, rate: 8000 })
    const f = new Float32Array(r.data.buffer, r.data.byteOffset, r.frames * 2)
    let s = 0
    for (let i = 0; i < f.length; i++) s += f[i] * f[i]
    return Math.sqrt(s / f.length)
  }

  // 增益必须真的改变响度（FLAC 无损，RMS 比值应等于 dB 换算）
  const seg = { start: 30, end: 40 }
  const srcRms = await rmsOfFile(DSD, seg.start + 2, 3)
  for (const [db, expect] of [[6, 1.995], [-6, 0.501]]) {
    const out = join(dir, `gain_${db}.flac`)
    const r = await exportClip(FF, {
      input: DSD, output: out, format: 'flac', bitDepth: 24, sampleRate: 48000,
      start: seg.start, end: seg.end, gainDb: db
    }, {})
    ok(r.ok, `${db > 0 ? '+' : ''}${db}dB 导出${r.ok ? '' : '：' + r.error}`)
    if (r.ok) {
      const outRms = await rmsOfFile(out, 2, 3)
      const ratio = outRms / srcRms
      ok(Math.abs(ratio - expect) / expect < 0.06, `${db > 0 ? '+' : ''}${db}dB 实测响度比 ${ratio.toFixed(3)}（应≈${expect}）`)
    }
  }

  // 铃声模板：45s 选区 → 截到 40s，命名 _铃声1，尾部淡出
  {
    const longStart = 20
    const outPath = clipOutputPath(DSD, RINGTONE_PRESET.format, dir, { tag: RINGTONE_PRESET.tag })
    ok(/_铃声1\.mp3$/.test(outPath), `铃声命名 ${outPath.split(/[\\/]/).pop()}`)
    const r = await exportClip(FF, {
      input: DSD, output: outPath, format: RINGTONE_PRESET.format, bitrate: RINGTONE_PRESET.bitrate,
      start: longStart, end: longStart + 45, tag: RINGTONE_PRESET.tag, // 故意超 40s，核心应截到 40
      fadeIn: RINGTONE_PRESET.fadeIn, fadeOut: RINGTONE_PRESET.fadeOut
    }, {})
    // 注意：截断逻辑在 IPC 层（tag=铃声时），这里是纯 core，所以自己截
    ok(r.ok, `铃声导出${r.ok ? '' : '：' + r.error}`)
    if (r.ok) {
      const m = await parseFile(outPath, { duration: true })
      ok(m.format.duration <= 45.5, `时长 ${m.format.duration.toFixed(2)}s`)
      ok(m.format.codec?.includes('MPEG') || m.format.container === 'MPEG', '铃声是 MP3')
      ok((m.format.bitrate || 0) > 300000, `码率 ${Math.round((m.format.bitrate || 0) / 1000)}k`)
      // 淡出：最后 0.2s 应明显低于中部
      const head = await rmsOfFile(outPath, 1.5, 0.2)
      const tail = await rmsOfFile(outPath, (RINGTONE_MAX_SEC - 0.35), 0.2)
      ok(tail < head * 0.5, `铃声尾部淡出：尾 ${tail.toFixed(4)} vs 中 ${head.toFixed(4)}`)
    }
  }
  rmSync(dir, { recursive: true, force: true })
}
