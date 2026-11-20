// 生成测试用 DSF（DSD 流，一阶 Σ-Δ 调制 1-bit）
// 结构（Sony DSF spec / ffmpeg dsfdec.c 一致）：DSD chunk(28B) + fmt chunk(64B) + data chunk
// 用法: node gen-dsf.mjs <out.dsf> [seconds] [freq]
import { writeFileSync } from 'node:fs'

const out = process.argv[2] || '.smoke/probe/test.dsf'
const seconds = Number(process.argv[3] || 3)
const freq = Number(process.argv[4] || 880)
const dsdRate = 2822400 // DSD64

const totalBits = Math.floor(seconds * dsdRate)
const totalBytes = Math.ceil(totalBits / 8)
const blockSize = 4096
const blocks = Math.ceil(totalBytes / blockSize)
const dataLen = blocks * blockSize

// 一阶 Σ-Δ：积分器累积目标信号与输出之差，过零输出 1-bit（bitsPerSample=1 → LSB first）
let integrator = 0
let outBit = 0
const bytes = Buffer.alloc(dataLen)
for (let i = 0; i < totalBits; i++) {
  const t = i / dsdRate
  const target = Math.sin(2 * Math.PI * freq * t)
  integrator += target - (outBit ? 1 : -1)
  outBit = integrator > 0 ? 1 : 0
  bytes[i >> 3] |= outBit << (i & 7)
}

const HEADER = 28 + 52 // DSD chunk(28) + fmt chunk(52，含 12B 头)
const fileSize = HEADER + 12 + dataLen

const dsd = Buffer.alloc(28)
dsd.write('DSD ', 0)
dsd.writeBigUInt64LE(28n, 4)          // 本 chunk 总大小
dsd.writeBigUInt64LE(BigInt(fileSize), 12) // 全文件大小
dsd.writeBigUInt64LE(0n, 20)          // id3 偏移：0=无

// fmt chunk 总大小 52 = 头12 + 载荷40
const fmt = Buffer.alloc(52)
fmt.write('fmt ', 0)
fmt.writeBigUInt64LE(52n, 4)          // chunk 总大小（含头）
fmt.writeUInt32LE(1, 12)              // format version
fmt.writeUInt32LE(0, 16)              // format id
fmt.writeUInt32LE(1, 20)              // channel type: mono
fmt.writeUInt32LE(1, 24)              // channel num
fmt.writeUInt32LE(dsdRate, 28)        // sampling frequency（实际 DSD 码率，ffmpeg 读后 /8）
fmt.writeUInt32LE(1, 32)              // bits per sample: 1（DSD_LSBF_PLANAR）
fmt.writeBigUInt64LE(BigInt(totalBits), 36) // sample count（每声道，bit 数）
fmt.writeUInt32LE(blockSize, 44)      // block size per channel
fmt.writeUInt32LE(0, 48)              // reserved

const data = Buffer.alloc(12)
data.write('data', 0)
data.writeBigUInt64LE(BigInt(12 + dataLen), 4)

writeFileSync(out, Buffer.concat([dsd, fmt, data, bytes]))
console.log('[gen-dsf]', out, `${seconds}s @${dsdRate}Hz, ${(dataLen / 1024).toFixed(0)}KiB`)
