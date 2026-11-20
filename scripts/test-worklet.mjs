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

  // 逐样本比对前 1 秒：左右声道必须都是原始正弦（验证半帧不错位）
  let maxErr = 0
  for (let b = 0; b < RATE / BLOCK; b++) {
    for (let i = 0; i < BLOCK; i++) {
      const idx = b * BLOCK + i
      maxErr = Math.max(maxErr, Math.abs(outL[b][i] - expected[idx * 2]), Math.abs(outR[b][i] - expected[idx * 2 + 1]))
    }
  }
  ok(maxErr < 1e-6, `前 1 秒逐样本误差 ${maxErr.toExponential(2)}（<1e-6 表示左右声道与样本对齐）`)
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

console.log(process.exitCode ? 'WORKLET REGRESSION FAIL' : 'WORKLET REGRESSION PASS')
