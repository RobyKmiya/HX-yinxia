// 音匣 · 波形峰值提取（M5.2）
//
// 为什么不交给渲染层 decodeAudioData：
//   DSD/APE/WMA 浏览器解不了；即使能解，117 秒立体声要 45MB AudioBuffer、
//   8 分钟要 180MB，整库浏览会直接把渲染进程顶爆。
// 这里用 ffmpeg 降采样到 8kHz 单声道（数据量只有 48k 立体声的 1/12），
// 流式分桶算每桶最大绝对值，只把 N 个点交给 UI —— 内存是常数级。
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

/**
 * 计算波形峰值。
 * @param {string} ffmpegPath
 * @param {string} file
 * @param {{buckets?:number, rate?:number, durationSec?:number|null}} opts
 * @returns {Promise<{peaks:number[], duration:number, rate:number, buckets:number, ms:number}>}
 */
export function computePeaks(ffmpegPath, file, { buckets = 2000, rate = 8000, durationSec = null, onProgress = null } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const fail = (msg) => resolve({ peaks: [], duration: 0, rate, buckets, ms: Date.now() - t0, error: msg })
    if (!ffmpegPath || !existsSync(ffmpegPath)) return fail('ffmpeg 不存在')
    if (!existsSync(file)) return fail('文件不存在')

    const args = [
      '-v', 'error',
      '-i', file,
      '-map', '0:a:0',
      '-ac', '1',
      '-ar', String(rate),
      '-f', 'f32le',
      '-acodec', 'pcm_f32le',
      '-'
    ]
    const proc = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })

    // 已知时长 → 边解边分桶（常数内存）；未知 → 先攒着（有上限）
    const known = Number(durationSec) > 0
    const estFrames = known ? Math.round(durationSec * rate) : 0
    const bucketFrames = known ? Math.max(1, Math.floor(estFrames / buckets)) : 0
    const out = new Array(known ? buckets : 0).fill(0)
    const collected = known ? null : []
    let collectedCount = 0
    const MAX_COLLECT = rate * 60 * 30 // 未知时长时最多攒 30 分钟

    let carry = Buffer.alloc(0)
    let pos = 0 // 已处理帧数
    let bucket = 0
    let bucketPeak = 0
    let bucketFill = 0
    let err = ''

    proc.stderr.on('data', (d) => (err = (err + d.toString()).slice(-400)))
    proc.stdout.on('data', (chunk) => {
      let buf = carry.length ? Buffer.concat([carry, chunk]) : chunk
      const usable = buf.length - (buf.length % 4)
      if (usable <= 0) {
        carry = buf
        return
      }
      // 不能直接在 Buffer 上建 Float32Array 视图：byteOffset 不一定 4 字节对齐（会抛 RangeError）。
      // 8k 单声道数据量很小（32KB/s），拷贝一次比踩对齐坑划算。
      const ab = new ArrayBuffer(usable)
      buf.copy(Buffer.from(ab), 0, 0, usable)
      const f32 = new Float32Array(ab)
      for (let i = 0; i < f32.length; i++) {
        const v = f32[i]
        const a = v < 0 ? -v : v
        if (known) {
          if (a > bucketPeak) bucketPeak = a
          if (++bucketFill >= bucketFrames) {
            if (bucket < out.length) out[bucket] = bucketPeak
            bucket++
            bucketPeak = 0
            bucketFill = 0
          }
        } else if (collectedCount < MAX_COLLECT) {
          collected.push(a)
          collectedCount++
        }
        pos++
      }
      carry = buf.subarray(usable)
      // 进度：已知时长时用帧数算，否则按已攒量估算（避免 UI 一直转圈没反馈）
      if (onProgress) {
        const p = known && estFrames ? Math.min(0.99, pos / estFrames) : Math.min(0.99, collectedCount / MAX_COLLECT)
        onProgress(p)
      }
    })

    const finish = () => {
      let peaks = out
      if (!known) {
        // 拿到真实帧数后一次性分桶
        const n = Math.min(buckets, Math.max(1, collected.length))
        const size = Math.max(1, Math.floor(collected.length / n))
        peaks = new Array(n).fill(0)
        for (let i = 0; i < collected.length; i++) {
          const b = Math.min(n - 1, Math.floor(i / size))
          if (collected[i] > peaks[b]) peaks[b] = collected[i]
        }
      } else if (bucketFill > 0 && bucket < out.length) {
        out[bucket] = bucketPeak // 尾巴不足一桶也要记
      }
      // 归一化到 0..1（留 2% 余量，别让最大点贴顶）
      let max = 0
      for (const p of peaks) if (p > max) max = p
      const scale = max > 0 ? 1 / (max * 1.02) : 0
      const norm = peaks.map((p) => Math.round(Math.min(1, p * scale) * 1000) / 1000)
      resolve({
        peaks: norm,
        duration: pos / rate,
        rate,
        buckets: norm.length,
        ms: Date.now() - t0,
        error: err && !pos ? err.trim().slice(0, 200) : undefined
      })
    }

    proc.on('close', finish)
    proc.on('error', (e) => fail(String(e.message || e)))
  })
}
