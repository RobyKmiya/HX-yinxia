// 音匣 · 引擎B 解码参数回归
// 用法：node scripts/test-decode-args.mjs
// 锁两件事：①DSD 走滤波降频链；②-seek 必须在 -i 之前（否则拖进度条要等十秒才出声）
import { buildDecodeArgs, needsEngineB, probeDuration } from '../src/main/core/media.mjs'

const ok = (c, m) => {
  console.log(c ? 'PASS' : 'FAIL', m)
  if (!c) process.exitCode = 1
}

const dsd = buildDecodeArgs('E:/x/01.dsf', 48000, { seekSec: 238.9 })
const flac = buildDecodeArgs('E:/x/01.flac', 48000)

ok(needsEngineB('dsf') && needsEngineB('ape') && needsEngineB('wma'), '引擎B 覆盖 dsf/ape/wma')
ok(!needsEngineB('flac') && !needsEngineB('mp3'), '引擎A 格式不误入引擎B')

const afD = dsd[dsd.indexOf('-af') + 1]
ok(/highpass/.test(afD) && /lowpass/.test(afD) && /aresample=48000/.test(afD), `DSD 滤波链：${afD}`)
const afF = flac[flac.indexOf('-af') + 1]
ok(!/lowpass/.test(afF) && /aresample=48000/.test(afF), `非 DSD 只重采样：${afF}`)

const si = dsd.indexOf('-ss')
const ii = dsd.indexOf('-i')
ok(si >= 0 && si < ii, `-ss 在 -i 之前（-ss@${si} < -i@${ii}），sk=${dsd[si + 1]}`)
ok(flac.indexOf('-ss') === -1, '无 seek 时不带 -ss')
ok(dsd.includes('pcm_f32le') && dsd[dsd.indexOf('-ac') + 1] === '2', '输出 f32le 交错立体声')

// seek 值必须原样透传（渲染层用 base 计算位置，两处必须一致）
const dsd2 = buildDecodeArgs('E:/x/01.dsf', 44100, { seekSec: 0 })
ok(dsd2[dsd2.indexOf('-af') + 1].includes('aresample=44100'), '目标采样率跟随 AudioContext')

// probeDuration 必须走快路（只读头信息）：8 分钟 DSD 整曲解码要 33 秒，快路 <1 秒
import { existsSync } from 'node:fs'
const FF = 'D:/DSH/yinxia/node_modules/ffmpeg-static/ffmpeg.exe'
const REAL = 'E:/Music/永恒摇滚/万能青年旅店 DELUXE DSD REMASTERED DSF分轨/06.秦皇岛.dsf'
if (existsSync(REAL) && existsSync(FF)) {
  const t0 = Date.now()
  const d = await probeDuration(FF, REAL)
  const ms = Date.now() - t0
  ok(d && Math.abs(d - 481) < 2, `probeDuration 结果 ${d && d.toFixed(2)}s（≈481s）`)
  ok(ms < 5000, `probeDuration 耗时 ${ms}ms（快路应 <5000，整曲解码是 33000+）`)
} else {
  console.log('SKIP probeDuration 实测（文件或 ffmpeg 不在）')
}

console.log(process.exitCode ? 'DECODE-ARGS FAIL' : 'DECODE-ARGS PASS')
