// 音匣 · 转换中心（M5.1）——ffmpeg 转码核心，不依赖 electron，便于 CLI 回归
//
// 设计依据：设计方案 §6.10。要点：
//  - 目标格式受 ffmpeg-static 实际编码器约束（无 APE 编码器、DSD 只解不编）
//  - 元数据与内嵌封面完整迁移；封面不支持的容器自动降级为「仅音频」重试
//  - 无损→无损默认回读校验（时长 + 采样率/位深）
import { spawn } from 'node:child_process'
import { existsSync, statSync, mkdirSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'

/** 目标格式矩阵：只列 ffmpeg-static 里确认存在的编码器 */
export const FORMATS = {
  mp3: {
    label: 'MP3', ext: 'mp3', codec: 'libmp3lame', lossy: true, cover: true,
    bitrates: [128, 160, 192, 256, 320], defaultBitrate: 320,
    vbr: true, bitDepths: [], sampleRates: [44100, 48000]
  },
  flac: {
    label: 'FLAC', ext: 'flac', codec: 'flac', lossy: false, cover: true,
    bitrates: [], vbr: false, bitDepths: [16, 24], defaultBitDepth: 24,
    sampleRates: [44100, 48000, 96000, 192000]
  },
  alac: {
    label: 'ALAC', ext: 'm4a', codec: 'alac', lossy: false, cover: true,
    bitrates: [], vbr: false, bitDepths: [16, 24], defaultBitDepth: 16,
    sampleRates: [44100, 48000, 96000]
  },
  aac: {
    label: 'AAC (M4A)', ext: 'm4a', codec: 'aac', lossy: true, cover: true,
    bitrates: [128, 192, 256, 320], defaultBitrate: 256,
    vbr: false, bitDepths: [], sampleRates: [44100, 48000]
  },
  ogg: {
    label: 'OGG Vorbis', ext: 'ogg', codec: 'libvorbis', lossy: true, cover: false,
    bitrates: [128, 192, 256, 320], defaultBitrate: 192,
    vbr: true, bitDepths: [], sampleRates: [44100, 48000]
  },
  opus: {
    label: 'Opus', ext: 'opus', codec: 'libopus', lossy: true, cover: false,
    bitrates: [96, 128, 160, 192, 256], defaultBitrate: 160,
    vbr: false, bitDepths: [], sampleRates: [48000]
  },
  wav: {
    label: 'WAV (PCM)', ext: 'wav', codec: 'pcm_s16le', lossy: false, cover: false,
    bitrates: [], vbr: false, bitDepths: [16, 24], defaultBitDepth: 16,
    sampleRates: [44100, 48000, 96000, 192000]
  },
  wv: {
    label: 'WavPack', ext: 'wv', codec: 'wavpack', lossy: false, cover: false,
    bitrates: [], vbr: false, bitDepths: [16, 24], defaultBitDepth: 24,
    sampleRates: [44100, 48000, 96000]
  },
  tta: {
    label: 'TTA', ext: 'tta', codec: 'tta', lossy: false, cover: false,
    bitrates: [], vbr: false, bitDepths: [16, 24], defaultBitDepth: 16,
    sampleRates: [44100, 48000]
  }
}

export function formatOf(key) {
  return FORMATS[String(key || '').toLowerCase()] || null
}

/** WAV 的位深要落到具体 pcm 编码器上 */
function codecFor(fmt, bitDepth) {
  if (fmt.ext === 'wav') return bitDepth === 24 ? 'pcm_s24le' : 'pcm_s16le'
  return fmt.codec
}

/**
 * 各无损编码器接受的 sample_fmt（2026-11-20 逐一实测，别凭经验猜）：
 *   flac  → s16 / s32      （s32p 会报 not supported）
 *   alac  → s16p / s32p    （s16 / s32 会报 not supported）
 *   wv    → s16p / s32p    （s16 / s32 会报 not supported）
 *   tta   → s16 / s32
 *   wav   → 由 pcm_s16le / pcm_s24le 决定，不需要 sample_fmt
 */
const SAMPLE_FMT = {
  flac: { 16: 's16', 24: 's32' },
  alac: { 16: 's16p', 24: 's32p' },
  wv: { 16: 's16p', 24: 's32p' },
  tta: { 16: 's16', 24: 's32' }
}

/**
 * 构造 ffmpeg 转码参数。
 * @param {{input:string,output:string,format:string,bitrate?:number,vbr?:boolean,
 *          sampleRate?:number|null,sampleFmt?:'cbr'|'vbr',bitDepth?:number|null,
 *          channels?:number|null,withCover?:boolean,ffmpegPath?:string}} o
 */
export function buildConvertArgs(o) {
  const fmt = formatOf(o.format)
  if (!fmt) throw new Error(`不支持的目标格式：${o.format}`)
  // -progress 走 stdout（渲染层要进度），stderr 只留错误
  const args = ['-v', 'error', '-nostats', '-progress', 'pipe:1', '-y', '-i', o.input]

  // 音轨 + 封面（有封面且容器支持时复制内嵌图，不重新编码）
  args.push('-map', '0:a:0')
  if (o.withCover && fmt.cover) args.push('-map', '0:v:0?')

  args.push('-map_metadata', '0', '-map_chapters', '-1')
  args.push('-c:a', codecFor(fmt, o.bitDepth))

  if (fmt.lossy) {
    const br = o.bitrate || fmt.defaultBitrate
    if (fmt.vbr && o.sampleFmt === 'vbr') {
      // lame/vorbis 用质量档；-1 档≈245kbps、-6≈115kbps
      const q = br >= 320 ? 0 : br >= 256 ? 2 : br >= 192 ? 4 : 6
      args.push('-q:a', String(q))
    } else {
      args.push('-b:a', `${br}k`)
    }
  }

  if (o.sampleRate) args.push('-ar', String(o.sampleRate))
  if (o.channels) args.push('-ac', String(o.channels))
  if (!fmt.lossy && o.bitDepth) {
    // 按「格式 key」查表，不能按 ext——ALAC 的 ext 是 m4a，会查不到
    const sf = SAMPLE_FMT[String(o.format).toLowerCase()]?.[o.bitDepth === 24 ? 24 : 16]
    if (sf) args.push('-sample_fmt', sf)
  }
  if (o.withCover && fmt.cover) args.push('-c:v', 'copy', '-disposition:v', 'attached_pic')
  // mp3 的封面要 ID3v2.3 才被多数播放器认
  if (fmt.ext === 'mp3') args.push('-id3v2_version', '3')

  args.push(o.output)
  return args
}

/** 解析 ffmpeg 的 `time=00:00:12.34` 进度（stderr 里按 -v error 不输出，需显式 -progress） */
export function parseProgress(line) {
  // -progress pipe:1 输出的 out_time_us=12345678
  const m = /out_time_us=(\d+)/.exec(line || '')
  if (!m) return null
  return Number(m[1]) / 1e6
}

/**
 * 跑一次转码。onProgress(秒) 会按 ffmpeg -progress 上报。
 * @returns {Promise<{ok:boolean, outPath?:string, error?:string, usedCover:boolean}>}
 */
export function convertOne(ffmpegPath, opts, { onProgress, durationSec, onSpawn } = {}) {
  return new Promise((resolve) => {
    if (!ffmpegPath || !existsSync(ffmpegPath)) return resolve({ ok: false, error: 'ffmpeg 不存在', usedCover: false })
    if (!existsSync(opts.input)) return resolve({ ok: false, error: '源文件不存在', usedCover: false })
    try {
      mkdirSync(dirname(opts.output), { recursive: true })
    } catch (err) {
      return resolve({ ok: false, error: '输出目录不可写：' + err.message, usedCover: false })
    }

    const attempt = (withCover) => {
      const args = buildConvertArgs({ ...opts, withCover })
      const proc = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      onSpawn?.({
        kill: () => {
          try {
            proc.kill()
          } catch {}
        }
      })
      let err = ''
      let buf = ''
      proc.stdout.on('data', (d) => {
        buf += d.toString()
        const lines = buf.split('\n')
        buf = lines.pop() || ''
        for (const l of lines) {
          const t = parseProgress(l)
          if (t != null && durationSec > 0) onProgress?.(Math.min(1, t / durationSec))
        }
      })
      proc.stderr.on('data', (d) => (err = (err + d.toString()).slice(-1500)))
      proc.on('error', (e) => resolve({ ok: false, error: String(e.message || e), usedCover: withCover }))
      proc.on('close', (code) => {
        if (code === 0 && existsSync(opts.output)) {
          onProgress?.(1)
          return resolve({ ok: true, outPath: opts.output, usedCover: withCover })
        }
        // 封面复制失败（容器不认 attached_pic）→ 去掉封面重试一次
        if (withCover) return attempt(false)
        resolve({ ok: false, error: (err || `ffmpeg 退出码 ${code}`).trim().slice(0, 300), usedCover: false })
      })
    }
    attempt(!!opts.withCover)
  })
}

/** 目标文件命名：同目录同名不覆盖时加序号；同格式转换加「(转换)」后缀 */
export function outputPathFor(input, format, outDir) {
  const fmt = formatOf(format)
  const srcExt = extname(input).slice(1).toLowerCase()
  const stem = basename(input, extname(input))
  const dir = outDir || dirname(input)
  const suffix = fmt.ext === srcExt ? ' (转换)' : ''
  let candidate = join(dir, `${stem}${suffix}.${fmt.ext}`)
  let i = 2
  while (existsSync(candidate)) {
    candidate = join(dir, `${stem}${suffix} (${i}).${fmt.ext}`)
    i++
    if (i > 50) break
  }
  return candidate
}

/** 无损→无损回读校验：时长差 ≤0.3s、位深/采样率不降级 */
export function verifyLossless(srcInfo, dstInfo, { allowBitDepthDrop = false } = {}) {
  const problems = []
  if (!dstInfo) return ['目标文件读不出信息']
  // music-metadata 的 format 用 bitsPerSample；自家 job 对象用 bitDepth，两种都认
  const bits = (f) => f?.bitDepth ?? f?.bitsPerSample ?? null
  if (srcInfo.duration && dstInfo.duration && Math.abs(srcInfo.duration - dstInfo.duration) > 0.3) {
    problems.push(`时长不符：源 ${srcInfo.duration.toFixed(2)}s / 目标 ${dstInfo.duration.toFixed(2)}s`)
  }
  const sb = bits(srcInfo)
  const db = bits(dstInfo)
  if (!allowBitDepthDrop && sb && db && db < sb) {
    problems.push(`位深降级：${sb}bit → ${db}bit`)
  }
  if (srcInfo.sampleRate && dstInfo.sampleRate && dstInfo.sampleRate < srcInfo.sampleRate) {
    problems.push(`采样率降级：${srcInfo.sampleRate} → ${dstInfo.sampleRate}`)
  }
  return problems
}

export function fileSize(p) {
  try {
    return statSync(p).size
  } catch {
    return 0
  }
}
