// 音匣 · 转换中心回归（真跑转码，不 mock）
// 用法：node scripts/test-convert.mjs
import { mkdtempSync, rmSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parseFile } from 'music-metadata'
import { buildConvertArgs, convertOne, outputPathFor, verifyLossless, FORMATS, formatOf } from '../src/main/core/convert.mjs'

const ok = (c, m) => {
  console.log(c ? 'PASS' : 'FAIL', m)
  if (!c) process.exitCode = 1
}
const FF = 'D:/DSH/yinxia/node_modules/ffmpeg-static/ffmpeg.exe'
const SRC = 'E:/Music/永恒摇滚/万能青年旅店 DELUXE DSD REMASTERED DSF分轨/01.狗尿馆.dsf'

// ---- 1. 参数构造 ----
{
  const a = buildConvertArgs({ input: 'in.dsf', output: 'out.mp3', format: 'mp3', bitrate: 320, sampleFmt: 'cbr' })
  ok(a.includes('libmp3lame') && a.includes('320k'), 'MP3 320k CBR 参数')
  ok(a.includes('-map_metadata') && a.indexOf('-progress') < a.indexOf('-i'), '-progress 在 -i 之前且带 -map_metadata')
  const b = buildConvertArgs({ input: 'in.flac', output: 'out.flac', format: 'flac', bitDepth: 24 })
  ok(b.includes('flac') && b.includes('s32'), 'FLAC 24bit → sample_fmt s32（实测 flac 不认 s32p）')
  const b2 = buildConvertArgs({ input: 'in.flac', output: 'out.m4a', format: 'alac', bitDepth: 24 })
  ok(b2.includes('s32p'), 'ALAC 24bit → sample_fmt s32p（实测 alac 不认 s32）')
  const b3 = buildConvertArgs({ input: 'in.flac', output: 'out.wv', format: 'wv', bitDepth: 16 })
  ok(b3.includes('s16p'), 'WavPack 16bit → sample_fmt s16p')
  const c = buildConvertArgs({ input: 'in.wav', output: 'out.wav', format: 'wav', bitDepth: 24 })
  ok(c.includes('pcm_s24le'), 'WAV 24bit → pcm_s24le')
  const d = buildConvertArgs({ input: 'in.dsf', output: 'o.m4a', format: 'alac', bitDepth: 16, withCover: true })
  ok(d.includes('alac') && d.includes('attached_pic') && d.includes('copy'), 'ALAC 带封面用 attached_pic 复制')
  ok(!formatOf('ape'), 'APE 无编码器 → formatOf 返回 null（设计：只解不编）')
  ok(Object.keys(FORMATS).length === 9, `格式矩阵 ${Object.keys(FORMATS).length} 种`)
}

// ---- 2. 命名避让 ----
{
  const dir = mkdtempSync('D:/DSH/yinxia/.smoke/cv-')
  const p1 = outputPathFor(join(dir, 'a.flac'), 'mp3', dir)
  ok(p1.endsWith('a.mp3'), `跨格式命名：${p1.split(/[\\/]/).pop()}`)
  const p2 = outputPathFor(join(dir, 'a.mp3'), 'mp3', dir)
  ok(p2.includes('(转换)'), `同格式命名加后缀：${p2.split(/[\\/]/).pop()}`)
  rmSync(dir, { recursive: true, force: true })
}

// ---- 3. 无损校验逻辑 ----
{
  const p = verifyLossless({ duration: 100, bitDepth: 24, sampleRate: 96000 }, { duration: 100.1, bitDepth: 24, sampleRate: 96000 })
  ok(p.length === 0, '无损一致 → 无问题')
  const q = verifyLossless({ duration: 100, bitDepth: 24, sampleRate: 96000 }, { duration: 101, bitDepth: 16, sampleRate: 48000 })
  ok(q.length === 3, `无损降级能检出 ${q.length} 条问题`)
}

// ---- 4. 真转码：DSD → FLAC(24/48) 与 MP3(320) ----
if (existsSync(SRC) && existsSync(FF)) {
  const src = await parseFile(SRC, { duration: true })
  const out = mkdtempSync('D:/DSH/yinxia/.smoke/cv2-')

  const flacPath = join(out, 'test.flac')
  const prog = []
  const r1 = await convertOne(FF, {
    input: SRC, output: flacPath, format: 'flac', bitDepth: 24, sampleRate: 48000, withCover: true
  }, { durationSec: src.format.duration, onProgress: (p) => prog.push(p) })
  ok(r1.ok, `FLAC 转码成功${r1.ok ? '' : '：' + r1.error}`)
  if (r1.ok) {
    const m = await parseFile(flacPath, { duration: true })
    ok(Math.abs(m.format.duration - src.format.duration) < 0.3, `FLAC 时长一致 ${m.format.duration.toFixed(2)}s`)
    ok(m.format.bitsPerSample === 24, `FLAC 位深 ${m.format.bitsPerSample}bit`)
    ok(m.format.sampleRate === 48000, `FLAC 采样率 ${m.format.sampleRate}`)
    ok(m.common.title === src.common.title && m.common.artist === src.common.artist, `元数据迁移：${m.common.title} / ${m.common.artist}`)
    ok((m.common.picture?.length || 0) > 0, `封面迁移 ${m.common.picture?.[0]?.data?.length || 0}B`)
    ok(prog.length > 0 && prog[prog.length - 1] === 1, `进度上报 ${prog.length} 次，末值 ${prog[prog.length - 1]}`)
    // 用户显式指定了采样率/位深时不与源比较（DSD 源 1bit/2.8MHz 必然"高"于任何 PCM 目标）
    const refNoOverride = { duration: src.format.duration, bitDepth: null, sampleRate: null }
    ok(verifyLossless(refNoOverride, m.format).length === 0, '无损校验通过（仅比时长）')
    const refStrict = { duration: src.format.duration, bitDepth: 32, sampleRate: 192000 }
    ok(verifyLossless(refStrict, m.format).length === 2, '源参数更高时能检出位深+采样率降级')
  }

  const mp3Path = join(out, 'test.mp3')
  const r2 = await convertOne(FF, { input: SRC, output: mp3Path, format: 'mp3', bitrate: 320, withCover: true }, { durationSec: src.format.duration })
  ok(r2.ok, `MP3 转码成功${r2.ok ? '' : '：' + r2.error}`)
  if (r2.ok) {
    const m = await parseFile(mp3Path, { duration: true })
    ok(Math.abs(m.format.duration - src.format.duration) < 0.4, `MP3 时长 ${m.format.duration.toFixed(2)}s`)
    ok(m.format.codec?.includes('MPEG') || m.format.container === 'MPEG', `MP3 容器 ${m.format.container}`)
    ok((m.common.picture?.length || 0) > 0, 'MP3 封面迁移')
    ok(statSync(mp3Path).size > 1000, `MP3 体积 ${(statSync(mp3Path).size / 1024 / 1024).toFixed(1)}MB`)
  }

  // 失败路径：源不存在
  const r3 = await convertOne(FF, { input: join(out, 'nope.dsf'), output: join(out, 'x.flac'), format: 'flac' }, {})
  ok(!r3.ok && /源文件不存在/.test(r3.error), '源缺失能报错')

  rmSync(out, { recursive: true, force: true })
} else {
  console.log('SKIP 真转码（源文件或 ffmpeg 不在）')
}

console.log(process.exitCode ? 'CONVERT REGRESSION FAIL' : 'CONVERT REGRESSION PASS')
