// DoP 字节级回归：DSF 头解析 / 位序归一 / 块级泵 / DoP 打包（标记交替/字节序/容器/相位连续）
// 规格基准：DoP open Standard v1.1 —— 24bit 词 = 8bit 标记(0x05/0xFA 按帧交替) + 16bit DSD；
// 载波 = DSD 码率/16；32bit 容器左对齐(<<8)；老位在 t0=高位。
// 用法: node scripts/test-dop.mjs
import { writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseDsf, startDsfBytePump, DoPPacker, dopCarrier, dsdMultiplier, dsfSeekOffset } from '../src/main/core/dop.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
let pass = 0, fail = 0
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
}

const work = join(root, '.smoke', 'run-dop-test')
mkdirSync(work, { recursive: true })

/** 手工造 DSF：立体声/单声道，bitsPerSample 可选 1/8，数据块 4096B/声道 */
function makeDsf(path, { channels = 2, bits = 1, rate = 2822400, dataBytesPerCh, pattern }) {
  const blockSize = 4096
  const blocks = Math.ceil(dataBytesPerCh / blockSize)
  const padded = blocks * blockSize
  const dsd = Buffer.alloc(28)
  dsd.write('DSD ', 0)
  dsd.writeBigUInt64LE(28n, 4)
  const fmtSize = 52
  const fileSize = 28 + fmtSize + 12 + padded * channels
  dsd.writeBigUInt64LE(BigInt(fileSize), 12)
  dsd.writeBigUInt64LE(0n, 20)
  const fmt = Buffer.alloc(fmtSize)
  fmt.write('fmt ', 0)
  fmt.writeBigUInt64LE(BigInt(fmtSize), 4)
  fmt.writeUInt32LE(1, 12) // version
  fmt.writeUInt32LE(0, 16) // format id
  fmt.writeUInt32LE(channels === 1 ? 1 : 3, 20) // channel type
  fmt.writeUInt32LE(channels, 24)
  fmt.writeUInt32LE(rate, 28)
  fmt.writeUInt32LE(bits, 32)
  fmt.writeBigUInt64LE(BigInt(dataBytesPerCh * 8), 36) // sample count（每声道 bit 数）
  fmt.writeUInt32LE(blockSize, 44)
  const data = Buffer.alloc(12)
  data.write('data', 0)
  data.writeBigUInt64LE(BigInt(12 + padded * channels), 4)
  // 数据：块间按声道交替
  const payload = Buffer.alloc(padded * channels)
  for (let b = 0; b < blocks; b++) {
    for (let c = 0; c < channels; c++) {
      for (let i = 0; i < blockSize; i++) {
        const src = b * blockSize + i
        payload[(b * channels + c) * blockSize + i] = src < dataBytesPerCh ? pattern(src, c) : 0
      }
    }
  }
  writeFileSync(path, Buffer.concat([dsd, fmt, data, payload]))
  return { blocks, padded }
}

function main() {
  console.log('[test-dop] DoP 字节级回归')

  // ---- 1) parseDsf 头解析 ----
  const dsf1 = join(work, 't1.dsf')
  makeDsf(dsf1, { channels: 2, bits: 1, rate: 2822400, dataBytesPerCh: 8192, pattern: () => 0 })
  const info = parseDsf(dsf1)
  check('parseDsf 读出声道数', info?.channels === 2, JSON.stringify(info))
  check('parseDsf 读出码率', info?.rate === 2822400, JSON.stringify(info))
  check('parseDsf bits=1', info?.bits === 1)
  check('parseDsf 时长 = bits/rate', Math.abs(info.duration - 8192 * 8 / 2822400) < 1e-9, String(info.duration))
  check('parseDsf dataOffset = 28+52+12', info?.dataOffset === 92, String(info?.dataOffset))
  check('dopCarrier(2.8224M)=176400', dopCarrier(2822400) === 176400)
  check('dsdMultiplier(2.8224M)=64', dsdMultiplier(2822400) === 64)
  check('dsfSeekOffset 块对齐', dsfSeekOffset(info, 0.002) === 0 && dsfSeekOffset(info, 0.02) === 4096,
    `${dsfSeekOffset(info, 0.002)},${dsfSeekOffset(info, 0.02)}`)

  // ---- 2) 位序归一：bitsPerSample=1（LSB first）→ 位反转；bitsPerSample=8 原样 ----
  // 用已知 pattern 的单声道 8 字节 DSF 验证泵输出
  const seq = [0b00000001, 0b00000010, 0b00000100, 0b10000000, 0xFF, 0x00, 0x55, 0xAA]
  const dsf2 = join(work, 't2-mono8.dsf')
  makeDsf(dsf2, { channels: 1, bits: 1, rate: 2822400, dataBytesPerCh: 8, pattern: (i) => seq[i] })
  const chunks = []
  startDsfBytePump(dsf2, parseDsf(dsf2), 0, async (b) => chunks.push(Buffer.from(b)), () => {})
  // 泵是异步的，同步等不方便——改用小样本同步断言：等 50ms
  setTimeout(() => {
    const out = Buffer.concat(chunks)
    check('泵输出按块粒度（4096B 含补零）', out.length === 4096, String(out.length))
    // LSB-first → 位反转后 MSB=最老位
    const rev = (x) => { let r = 0; for (let b = 0; b < 8; b++) if (x & (1 << b)) r |= 0x80 >> b; return r }
    check('位反转正确（MSB=最老位）', seq.every((v, i) => out[i] === rev(v)),
      `${[...out.slice(0, 8)].map((x) => x.toString(2).padStart(8, '0')).join(',')} vs ${seq.map((v) => rev(v).toString(2).padStart(8, '0')).join(',')}`)

    // ---- 3) DoP 打包器：stereo 帧结构与标记交替 ----
    const pk = new DoPPacker({ channels: 2, container: 32 })
    const inter = Buffer.from([0xAB, 0xCD, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66]) // L,L,R,R,L,L,R,R 两帧
    const out32 = pk.pack(inter)
    check('32bit 容器输出 8B/帧', out32.length === 16, String(out32.length))
    const wL0 = out32.readUInt32LE(0), wR0 = out32.readUInt32LE(4)
    const wL1 = out32.readUInt32LE(8), wR1 = out32.readUInt32LE(12)
    check('帧0 标记=0x05（L/R 同值）', (wL0 >>> 24) === 0x05 && (wR0 >>> 24) === 0x05,
      `L=${wL0.toString(16)} R=${wR0.toString(16)}`)
    check('帧1 标记=0xFA（交替）', (wL1 >>> 24) === 0xFA && (wR1 >>> 24) === 0xFA)
    check('帧0 L 词 = 05 ABCD 左对齐', wL0 === ((0x05 << 16 | 0xAB << 8 | 0xCD) << 8) >>> 0, wL0.toString(16))
    check('帧0 R 词 = 05 1122 左对齐', wR0 === ((0x05 << 16 | 0x11 << 8 | 0x22) << 8) >>> 0, wR0.toString(16))
    check('帧1 L 词 = FA 3344', wL1 === ((0xFA << 16 | 0x33 << 8 | 0x44) << 8) >>> 0, wL1.toString(16))

    // ---- 4) 跨块相位连续：第一包奇数帧后，下一包标记应继续交替 ----
    const pk2 = new DoPPacker({ channels: 2, container: 32 })
    const half = Buffer.from([0x11, 0x22, 0x33, 0x44]) // 单帧
    const o1 = pk2.pack(half) // 帧0: 05
    const o2 = pk2.pack(half) // 帧1: FA（延续）
    check('跨块相位连续（05→FA）', (o1.readUInt32LE(0) >>> 24) === 0x05 && (o2.readUInt32LE(0) >>> 24) === 0xFA)

    // ---- 5) 24bit 紧凑容器：3B/声道 ----
    const pk3 = new DoPPacker({ channels: 2, container: 24 })
    const o24 = pk3.pack(Buffer.from([0xAB, 0xCD, 0x11, 0x22]))
    check('24bit 容器输出 6B/帧', o24.length === 6, String(o24.length))
    check('24bit 帧 = L词(05 ABCD) + R词(05 1122)',
      o24[0] === 0x05 && o24[1] === 0xAB && o24[2] === 0xCD && o24[3] === 0x05 && o24[4] === 0x11 && o24[5] === 0x22,
      [...o24].map((x) => x.toString(16)).join(' '))

    // ---- 6) 单声道 → L 复制到 R ----
    const pk4 = new DoPPacker({ channels: 1, container: 32 })
    const omono = pk4.pack(Buffer.from([0xAB, 0xCD])) // 单声道一帧 = 2 字节
    const mwl = omono.readUInt32LE(0), mwr = omono.readUInt32LE(4)
    check('单声道 L=R 复制', mwl === mwr && (mwl >>> 24) === 0x05, `${mwl.toString(16)} vs ${mwr.toString(16)}`)

    // ---- 7) 非法声道拒绝 ----
    let threw = false
    try { new DoPPacker({ channels: 6 }) } catch { threw = true }
    check('多声道 DoP 抛错（回退路径）', threw)

    // ---- 8) DSF 立体声块交错：泵输出 = L,R 逐字节交错 ----
    const dsf3 = join(work, 't3-stereo.dsf')
    makeDsf(dsf3, { channels: 2, bits: 8, rate: 2822400, dataBytesPerCh: 8, pattern: (i, c) => (c === 0 ? 0x10 + i : 0x80 + i) })
    const chunks3 = []
    startDsfBytePump(dsf3, parseDsf(dsf3), 0, async (b) => chunks3.push(Buffer.from(b)), () => {})
    setTimeout(() => {
      const out3 = Buffer.concat(chunks3)
      // 8bit 源 MSB-first，无需反转；交错后 i 偶数=L、奇数=R
      const okStereo = out3.length === 8192 && out3[0] === 0x10 && out3[1] === 0x80 && out3[2] === 0x11 && out3[3] === 0x81
      check('立体声块交错正确（L,R,L,R…）', okStereo,
        [...out3.slice(0, 8)].map((x) => x.toString(16)).join(','))
      cleanup()
    }, 80)
  }, 80)

  function cleanup() {
    try { rmSync(work, { recursive: true, force: true }) } catch {}
    console.log(`\n[test-dop] PASS ${pass} / FAIL ${fail}`)
    process.exit(fail ? 1 : 0)
  }
}

main()
