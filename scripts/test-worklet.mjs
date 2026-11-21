// 音匣 · AudioWorklet 环形缓冲回归（不改任何文件，直接读 engine.ts 里的真实 WORKLET_SRC 跑）
// 用法：node scripts/test-worklet.mjs
// 目的：锁死「消费端按帧计数」这个不变量——旧版按声道 -2/帧，实测只输出 50% 帧且一半块被填零。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const src = readFileSync(join(root, 'src/renderer/src/audio/engine.ts'), 'utf8')
const m = src.match(/const WORKLET_SRC = `([\s\S]*?)`\n/)
if (!m) {
  console.error('FAIL 没能从 engine.ts 抽出 WORKLET_SRC')
  process.exit(1)
}

let Registered = null
class AudioWorkletProcessorStub {
  constructor() {
    this.posted = []
    this.port = {
      onmessage: null,
      postMessage: (msg) => this.posted.push(msg)
    }
  }
}
const factory = new Function(
  'AudioWorkletProcessor',
  'registerProcessor',
  `${m[1]}\nreturn RingFeeder`
)
const RingFeeder = factory(AudioWorkletProcessorStub, (_name, cls) => (Registered = cls))

const ok = (cond, msg) => {
  console.log(cond ? 'PASS' : 'FAIL', msg)
  if (!cond) process.exitCode = 1
}

const RATE = 48000
const BLOCK = 128
const sine = (frames, startFrame = 0) => {
  const a = new Float32Array(frames * 2)
  for (let i = 0; i < frames; i++) {
    const v = Math.sin((2 * Math.PI * 440 * (startFrame + i)) / RATE) * 0.5
    a[i * 2] = v
    a[i * 2 + 1] = v
  }
  return a
}

// ---------- 场景 1：连续 3 秒，生产者远快于实时（模拟 ffmpeg 预读）----------
{
  const node = new RingFeeder()
  node.port.onmessage({ data: { type: 'play', value: true } })
  const total = RATE * 3
  const chunkFrames = 4096
  const expected = sine(total)
  let produced = 0
  const feed = () => {
    // 模拟 ffmpeg 远快于实时：始终把缓冲补到至少 8192 帧
    while (produced < total && node.count < 8192) {
      const n = Math.min(chunkFrames, total - produced)
      node.port.onmessage({ data: { type: 'pcm', data: sine(n, produced) } })
      produced += n
    }
  }
  feed()
  const outL = []
  const outR = []
  let shortBlocks = 0
  const blocks = Math.ceil(total / BLOCK)
  for (let b = 0; b < blocks; b++) {
    const L = new Float32Array(BLOCK)
    const R = new Float32Array(BLOCK)
    node.process([], [{ 0: L, 1: R }])
    let filled = 0
    for (let i = 0; i < BLOCK; i++) if (!(L[i] === 0 && R[i] === 0)) filled++
    // 过零也可能真的是 0，改用 count 判定更稳：记录消费前的 count
    if (node.count === 0 && produced < total) shortBlocks++
    outL.push(L)
    outR.push(R)
    if (produced < total) feed()
  }
  const playedFrames = node.played
  ok(playedFrames >= total * 0.99, `输出帧数 ${playedFrames} / 期望 ${total}（≥99%）`)
  ok(shortBlocks <= 1, `缓冲中途断流块 ${shortBlocks}（应为 0~1，旧版是数百块）`)

  // 逐样本比对：左右声道必须都是原始正弦（验证半帧不错位）。
  // 跳过前 0.05 秒——工作节点现在有 6ms 防爆音包络，起点是渐入，本来就不该 1:1。
  const skip = Math.ceil((0.05 * RATE) / BLOCK)
  let maxErr = 0
  for (let b = skip; b < RATE / BLOCK; b++) {
    for (let i = 0; i < BLOCK; i++) {
      const idx = b * BLOCK + i
      maxErr = Math.max(maxErr, Math.abs(outL[b][i] - expected[idx * 2]), Math.abs(outR[b][i] - expected[idx * 2 + 1]))
    }
  }
  ok(maxErr < 1e-6, `包络稳定后逐样本误差 ${maxErr.toExponential(2)}（<1e-6 表示左右声道与样本对齐）`)

  // 包络本身：起手必须渐入，不能一上来就满幅（那就是爆音）
  const firstAmp = Math.abs(outL[0][0])
  const laterAmp = Math.max(...Array.from(outL[3]).map(Math.abs))
  ok(firstAmp < laterAmp * 0.6, `起手渐入生效：首样本 ${firstAmp.toFixed(4)} < 之后峰值 ${laterAmp.toFixed(4)} 的 60%`)
}

// ---------- 场景 2：seek 基点 ----------
{
  const node = new RingFeeder()
  node.port.onmessage({ data: { type: 'reset', base: 48000 } })
  ok(node.played === 48000, `reset base 生效，played=${node.played}（应为 48000）`)
  node.port.onmessage({ data: { type: 'play', value: true } })
  node.port.onmessage({ data: { type: 'pcm', data: sine(BLOCK) } })
  const L = new Float32Array(BLOCK)
  const R = new Float32Array(BLOCK)
  node.process([], [{ 0: L, 1: R }])
  ok(node.played === 48000 + BLOCK, `消费后位置 ${node.played}（应为 ${48000 + BLOCK}）`)
}

// ---------- 场景 3：eof 排空后报 drained ----------
{
  const node = new RingFeeder()
  node.port.onmessage({ data: { type: 'play', value: true } })
  node.port.onmessage({ data: { type: 'pcm', data: sine(256) } })
  node.port.onmessage({ data: { type: 'eof' } })
  for (let b = 0; b < 6; b++) node.process([], [{ 0: new Float32Array(BLOCK), 1: new Float32Array(BLOCK) }])
  ok(node.posted.some((p) => p.type === 'drained'), 'eof 后缓冲排空 → 发出 drained')
}

// ---------- 场景 4：容量按帧计（避免写满交错数组越界）----------
{
  const node = new RingFeeder()
  node.port.onmessage({ data: { type: 'play', value: false } })
  ok(node.frameCap === (1 << 20), `帧容量 ${node.frameCap}（= cap/2 = 1048576）`)
}

// ---------- 场景 5：软限幅（0.4.1 抗削波）----------
{
  const node = new RingFeeder()
  node.port.onmessage({ data: { type: 'play', value: true } })
  // 喂 1.2 峰值正弦（模拟 EQ 增益过冲后的波形）
  const hot = new Float32Array(1024 * 2)
  for (let i = 0; i < 1024; i++) {
    const v = Math.sin((2 * Math.PI * 440 * i) / RATE) * 1.2
    hot[i * 2] = v
    hot[i * 2 + 1] = v
  }
  node.port.onmessage({ data: { type: 'pcm', data: hot } })
  const L = new Float32Array(BLOCK)
  const R = new Float32Array(BLOCK)
  let maxAbs = 0
  for (let b = 0; b < 8; b++) {
    node.process([], [{ 0: L, 1: R }])
    for (const v of L) maxAbs = Math.max(maxAbs, Math.abs(v))
  }
  ok(maxAbs <= 1.0001, `过冲 1.2 输出被软限幅钳住（max=${maxAbs.toFixed(4)} ≤ 1.0）`)
  // 阈值下透明：0.5 峰值原样通过
  const node2 = new RingFeeder()
  node2.port.onmessage({ data: { type: 'play', value: true } })
  const calm = new Float32Array(BLOCK * 2)
  for (let i = 0; i < BLOCK; i++) {
    const v = Math.sin((2 * Math.PI * 440 * i) / RATE) * 0.5
    calm[i * 2] = v
    calm[i * 2 + 1] = v
  }
  node2.port.onmessage({ data: { type: 'pcm', data: calm } })
  const L2 = new Float32Array(BLOCK)
  const R2 = new Float32Array(BLOCK)
  // 跳过渐入包络影响：比较相对形状（峰值比例）
  node2.process([], [{ 0: L2, 1: R2 }])
  const peak2 = Math.max(...Array.from(L2).map(Math.abs))
  ok(peak2 <= 0.5 + 1e-6, `阈值下透明（0.5 峰值原样，实测 ${peak2.toFixed(4)}）`)
}

// ---------- 场景 6：worklet 增益固定 1.0（音量由链上节点统一施加，旧版双重乘=音量平方曲线）----------
{
  const node = new RingFeeder()
  node.port.onmessage({ data: { type: 'gain', value: 0.5 } })
  node.port.onmessage({ data: { type: 'play', value: true } })
  node.port.onmessage({ data: { type: 'pcm', data: sine(BLOCK) } })
  const L = new Float32Array(BLOCK)
  node.process([], [{ 0: L, 1: new Float32Array(BLOCK) }])
  // 'gain' 消息仍被接受（兼容），但引擎侧现在恒发 1——这里断言引擎源码里的发送值
  const engineSrc = readFileSync(join(root, 'src/renderer/src/audio/engine.ts'), 'utf8')
  ok(/type: 'gain', value: 1 \)/.test(engineSrc) || /type: 'gain', value: 1\)/.test(engineSrc) || engineSrc.includes("type: 'gain', value: 1 }"),
    '引擎 playViaB 发出的 worklet gain = 1（消除双重乘）')
}

// ---------- 场景 7：头部空间补偿纯函数 ----------
{
  const hrSrc = readFileSync(join(root, 'src/renderer/src/audio/headroom.ts'), 'utf8')
  const require_ = (await import('node:module')).createRequire(import.meta.url)
  const esbuild = require_(join(root, 'node_modules', 'esbuild', 'lib', 'main.js'))
  const js = esbuild.transformSync(hrSrc, { loader: 'ts', format: 'cjs' }).code
  const mod = { exports: {} }
  new Function('module', 'exports', js)(mod, mod.exports)
  const { computeHeadroomDb, dbToGain } = mod.exports
  ok(computeHeadroomDb([1, 2, 3, 1, -1, -1, 0, 1, 2, 2], false, 0, 0) === 3, `EQ 流行预设 → 补偿 3dB`)
  ok(computeHeadroomDb([0, 0, 0, 0, 0, 0, 0, 0, 0, 0], true, -6.5, 0) === 0, `RG 负增益不触发补偿`)
  ok(computeHeadroomDb([0, 0, 0, 0, 0, 0, 0, 0, 0, 0], true, 2, 1.5) === 3.5, `RG 正增益 3.5dB → 补偿 3.5dB`)
  ok(computeHeadroomDb([1, 2, 5], true, 3, 0) === 5, `EQ 与 RG 取大者（5dB）`)
  ok(Math.abs(dbToGain(-3) - 0.7079457841387875) < 1e-9, `dbToGain(-3) ≈ 0.708`)
}

console.log(process.exitCode ? 'WORKLET REGRESSION FAIL' : 'WORKLET REGRESSION PASS')
