// 音匣 · DSD→DoP（引擎C 专属，M6 顺序4）
// DSF 头解析 + 块级流式读取 + DoP 打包。规格对照 DoP open Standard v1.1（dsd-guide.com）：
//   * 每 24bit 词 = 8bit 标记 + 16bit DSD 数据（2 字节/声道/帧，老位在 t0=高位）
//   * 标记按「帧」交替 0x05/0xFA，同帧 L/R 同值；DAC 连续 32 个标记才切 DSD 模式
//   * 载波 = DSD 码率 / 16：DSD64→176.4k、128→352.8k、256→705.6k、512→1411.2k
//   * 32bit 容器：24bit 词左对齐（<<8）
// 不依赖 electron，可独立测试（scripts/test-dop.mjs）。
import { openSync, readSync, closeSync, fstatSync } from 'node:fs'

const BIT_REV = new Uint8Array(256)
for (let i = 0; i < 256; i++) {
  let r = 0
  for (let b = 0; b < 8; b++) if (i & (1 << b)) r |= 0x80 >> b
  BIT_REV[i] = r
}

export function isDsd(format) {
  const f = (format || '').toLowerCase()
  return f === 'dsf' || f === 'dff'
}

/**
 * 解析 DSF 头。fmt chunk 总大小 52/64（含 12B 头）——gen-dsf.mjs 里踩过的坑。
 * 返回 { rate(DSD 码率Hz), bits(1|8), channels, sampleCount(每声道 bit 数),
 *        duration(秒), dataOffset, blockSize, bytesPerChannel }
 * 非 DSF / 头非法返回 null。
 */
export function parseDsf(path) {
  let fd = -1
  try {
    fd = openSync(path, 'r')
    const head = Buffer.alloc(28 + 64 + 12)
    const got = readSync(fd, head, 0, head.length, 0)
    if (got < 56 || head.toString('ascii', 0, 4) !== 'DSD ') return null
    const fmtSize = Number(head.readBigUInt64LE(32)) // fmt chunk 总大小（含头）
    if (head.toString('ascii', 28, 32) !== 'fmt ' || fmtSize < 52) return null
    const version = head.readUInt32LE(40)
    const channelType = head.readUInt32LE(48)
    const channels = head.readUInt32LE(52)
    const rate = head.readUInt32LE(56)
    const bits = head.readUInt32LE(60)
    const sampleCount = Number(head.readBigUInt64LE(64))
    const blockSize = head.readUInt32LE(72)
    if (!rate || !channels || !sampleCount || (bits !== 1 && bits !== 8) || blockSize < 1) return null
    const dataOff = 28 + fmtSize
    const dataHead = Buffer.alloc(12)
    if (readSync(fd, dataHead, 0, 12, dataOff) < 12 || dataHead.toString('ascii', 0, 4) !== 'data') return null
    const bytesPerChannel = Math.ceil(sampleCount / 8)
    return {
      version, channelType, channels, rate, bits,
      sampleCount,
      duration: sampleCount / rate,
      dataOffset: dataOff + 12,
      blockSize,
      bytesPerChannel,
      fileSize: fstatSync(fd).size
    }
  } catch {
    return null
  } finally {
    if (fd >= 0) closeSync(fd)
  }
}

/** seek 秒 → 每声道 DSD 字节偏移（块对齐，误差 ≤ blockSize/rate ≈ 1.45ms） */
export function dsfSeekOffset(info, seekSec) {
  if (!(seekSec > 0)) return 0
  const byteOff = Math.floor(seekSec * info.rate / 8)
  const block = Math.floor(byteOff / info.blockSize) * info.blockSize
  return Math.min(block, Math.max(0, info.bytesPerChannel - info.blockSize))
}

/**
 * DSF → DoP 就绪的交错字节流泵（L,R,L,R…，每字节 MSB=最老位）。
 * onChunk(Buffer) 可异步（背压）；onEnd({code}) 在读完/出错时回调。
 * 返回 { kill() }。bitsPerSample=1（LSB first）→ 逐字节位反转归一。
 */
export function startDsfBytePump(path, info, seekSec, onChunk, onEnd, { blocksPerChunk = 16 } = {}) {
  let killed = false
  let fd = -1
  const kill = () => { killed = true }
  void (async () => {
    try {
      fd = openSync(path, 'r')
      const block = info.blockSize
      const ch = info.channels
      let byteOff = dsfSeekOffset(info, seekSec)
      // 起始块号（块内偏移不支持，块对齐足够）
      let blockIdx = Math.floor(byteOff / block)
      const lsbFirst = info.bits === 1
      const raw = Buffer.alloc(block * ch)
      while (!killed && blockIdx * block < info.bytesPerChannel) {
        // 读一整排块（每声道一块）
        let ok = true
        for (let c = 0; c < ch && ok; c++) {
          // DSF 数据排布：块间按声道交替 —— 第 blockIdx 排 = ch0 的 blockIdx 号块，紧接 ch1 的
          const want = block
          const filePos = info.dataOffset + (blockIdx * ch + c) * block
          const got = readSync(fd, raw.subarray(c * block, c * block + want), 0, want, filePos)
          if (got < want) {
            // 尾块不足：按读到的算，剩余当静默
            raw.subarray(c * block + got, c * block + want).fill(0)
            if (got === 0 && c === 0) ok = false
          }
        }
        if (!ok) break
        // 交错化 + 位归一
        const inter = Buffer.alloc(block * ch)
        for (let i = 0; i < block; i++) {
          for (let c = 0; c < ch; c++) inter[i * ch + c] = raw[c * block + i]
        }
        if (lsbFirst) {
          for (let i = 0; i < inter.length; i++) inter[i] = BIT_REV[inter[i]]
        }
        await onChunk(inter)
        blockIdx++
      }
      onEnd?.({ code: killed ? 1 : 0 })
    } catch (err) {
      onEnd?.({ code: -1, stderr: String(err?.message || err) })
    } finally {
      if (fd >= 0) closeSync(fd)
    }
  })()
  return { kill }
}

/**
 * DoP 打包器（有状态：标记交替跨块连续）。
 * 输入：交错 DSD 字节流（L,R,…；MSB=最老位），每声道 2 字节出一帧。
 * 输出按协商容器：container=32 → s32le（词左对齐 <<8，4B/声道）；container=24 → 3 字节紧凑 24bit。
 * 单声道 → L 复制到 R；声道数 ≠ 1/2 → 抛错（回退引擎B）。
 */
export class DoPPacker {
  constructor({ channels = 2, container = 32 } = {}) {
    if (channels !== 1 && channels !== 2) throw new Error(`DoP 仅支持 mono/stereo，收到 ${channels} 声道`)
    if (container !== 24 && container !== 32) throw new Error(`DoP 容器仅支持 24/32，收到 ${container}`)
    this.channels = channels
    this.container = container
    this.frameIdx = 0 // 标记交替：偶数帧 0x05、奇数帧 0xFA，跨块连续
  }

  /** 交错 DSD 字节 → PCM 帧；n 须为声道数偶数倍（2 字节/声道/帧） */
  pack(interBytes) {
    const ch = this.channels
    const width = this.container / 8
    const bytesPerFrameIn = ch * 2 // 每帧输入：每声道 2 字节
    const usable = Math.floor(interBytes.length / bytesPerFrameIn) * bytesPerFrameIn
    if (usable <= 0) return Buffer.alloc(0)
    const frames = usable / bytesPerFrameIn
    const out = Buffer.alloc(frames * width * 2)
    let o = 0
    for (let f = 0; f < frames; f++) {
      const tag = (this.frameIdx & 1) === 0 ? 0x05 : 0xFA
      this.frameIdx++
      const base = f * bytesPerFrameIn
      // b1=老字节（时间在前）→ 高 8 位；b2=新字节 → 低 8 位
      const l1 = interBytes[base], l2 = interBytes[base + 1]
      const r1 = ch === 2 ? interBytes[base + 2] : l1
      const r2 = ch === 2 ? interBytes[base + 3] : l2
      const wl = ((tag << 16) | (l1 << 8) | l2) >>> 0
      const wr = ((tag << 16) | (r1 << 8) | r2) >>> 0
      if (this.container === 32) {
        // ⚠️ << 会返回带符号 int32（0xFA 开头的词溢出成负数），必须 >>> 0 再写
        out.writeUInt32LE((wl << 8) >>> 0, o) // 24bit 词左对齐进 32bit 容器
        out.writeUInt32LE((wr << 8) >>> 0, o + 4)
        o += 8
      } else {
        out[o] = wl >> 16; out[o + 1] = wl >> 8; out[o + 2] = wl
        out[o + 3] = wr >> 16; out[o + 4] = wr >> 8; out[o + 5] = wr
        o += 6
      }
    }
    return out
  }
}

/** DSD 码率 → DoP 载波采样率 */
export function dopCarrier(dsdRate) {
  return Math.round(dsdRate / 16)
}

/** 展示用：DSD 码率 → 倍数（2.8224M→64） */
export function dsdMultiplier(dsdRate) {
  return Math.round(dsdRate / 44100)
}
