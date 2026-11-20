// 音匣 · 剪辑台核心（M5.2）：选区试听解码 + 选区导出
//
// 试听为什么不用引擎B 的流式泵：选区循环每次回跳都要重新 `-ss` 定位（实测 0.4~0.6s），
// 循环点必然有缝。改成把 [start,end] 一次性解成 PCM 交给渲染层做 AudioBuffer 循环播放，
// 循环点精确到采样，且不占用播放器的解码泵。
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { FORMATS, formatOf } from './convert.mjs'
import { buildAudioFilters, clampGain, clampRingtoneRange, RINGTONE_PRESET } from '../../shared/audio-filters.mjs'

/** 试听解码上限（秒）：120 秒 48k 立体声 f32 ≈ 46MB，超过就没意义了 */
export const PREVIEW_LIMIT_SEC = 120

/**
 * 解出选区的交错立体声 f32。
 * @returns {Promise<{ok:boolean, data?:Buffer, frames?:number, rate?:number, duration?:number, error?:string}>}
 */
export function decodeRange(ffmpegPath, file, { start, end, rate = 48000 } = {}) {
  return new Promise((resolve) => {
    if (!ffmpegPath || !existsSync(ffmpegPath)) return resolve({ ok: false, error: 'ffmpeg 不存在' })
    if (!existsSync(file)) return resolve({ ok: false, error: '文件不存在' })
    const s = Math.max(0, Number(start) || 0)
    const e = Math.max(s, Number(end) || 0)
    const dur = Math.min(PREVIEW_LIMIT_SEC, e - s)
    if (dur <= 0.01) return resolve({ ok: false, error: '选区太短' })

    const args = [
      '-v', 'error',
      '-ss', String(s),
      '-i', file,
      '-t', String(dur),
      '-map', '0:a:0',
      '-ac', '2',
      '-ar', String(rate),
      '-f', 'f32le',
      '-acodec', 'pcm_f32le',
      '-'
    ]
    const proc = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const bufs = []
    let bytes = 0
    let err = ''
    proc.stderr.on('data', (d) => (err = (err + d.toString()).slice(-400)))
    proc.stdout.on('data', (d) => {
      bufs.push(d)
      bytes += d.length
    })
    proc.on('error', (e) => resolve({ ok: false, error: String(e.message || e) }))
    proc.on('close', (code) => {
      if (code !== 0 && !bytes) return resolve({ ok: false, error: (err || `ffmpeg 退出码 ${code}`).trim().slice(0, 200) })
      const data = Buffer.concat(bufs)
      const frames = Math.floor(data.length / 8) // 2ch × f32
      if (!frames) return resolve({ ok: false, error: '没有解出音频' })
      resolve({ ok: true, data, frames, rate, duration: frames / rate })
    })
  })
}

/**
 * 往 output 里写下一个不冲突的文件名：{stem}_剪辑{n}.{ext}
 */
import { existsSync as exists } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
export function clipOutputPath(input, format, outDir, { existCheck = exists, tag = '剪辑' } = {}) {
  const fmt = formatOf(format)
  if (!fmt) throw new Error(`不支持的目标格式：${format}`)
  const stem = basename(input, extname(input))
  const dir = outDir || dirname(input)
  for (let n = 1; n <= 999; n++) {
    const p = join(dir, `${stem}_${tag}${n}.${fmt.ext}`)
    if (!existCheck(p)) return p
  }
  return join(dir, `${stem}_${tag}${Date.now()}.${fmt.ext}`)
}

/**
 * 构造选区导出参数。
 * 要点：-ss 放 -i 之前（输入侧快定位，DSD 也只要几百毫秒）；
 *      -t 作为输出时长；淡入淡出用 afade，输出侧时间轴从 0 起算。
 */
export function buildClipArgs(o) {
  const fmt = formatOf(o.format)
  if (!fmt) throw new Error(`不支持的目标格式：${o.format}`)
  const start = Math.max(0, Number(o.start) || 0)
  const endRaw = Math.max(start, Number(o.end) || 0)
  // 铃声模板在核心层就截到 40 秒，UI 与 IPC 不用各写一遍
  const end = o.tag === RINGTONE_PRESET.tag ? clampRingtoneRange(start, endRaw)[1] : endRaw
  const dur = Math.max(0.01, end - start)

  const args = ['-v', 'error', '-nostats', '-progress', 'pipe:1', '-y']
  args.push('-ss', String(start), '-i', o.input, '-t', String(dur))
  args.push('-map', '0:a:0')
  if (o.withCover !== false && fmt.cover) args.push('-map', '0:v:0?')
  args.push('-map_metadata', '0', '-map_chapters', '-1')

  const SAMPLE_FMT = { flac: { 16: 's16', 24: 's32' }, alac: { 16: 's16p', 24: 's32p' }, wv: { 16: 's16p', 24: 's32p' }, tta: { 16: 's16', 24: 's32' } }
  const codec = fmt.ext === 'wav' ? (o.bitDepth === 24 ? 'pcm_s24le' : 'pcm_s16le') : fmt.codec
  args.push('-c:a', codec)

  if (fmt.lossy) {
    const br = o.bitrate || fmt.defaultBitrate
    if (fmt.vbr && o.vbr) {
      const q = br >= 320 ? 0 : br >= 256 ? 2 : br >= 192 ? 4 : 6
      args.push('-q:a', String(q))
    } else {
      args.push('-b:a', `${br}k`)
    }
  }
  if (o.sampleRate) args.push('-ar', String(o.sampleRate))
  if (o.channels) args.push('-ac', String(o.channels))
  if (!fmt.lossy && o.bitDepth) {
    const sf = SAMPLE_FMT[String(o.format).toLowerCase()]?.[o.bitDepth === 24 ? 24 : 16]
    if (sf) args.push('-sample_fmt', sf)
  }

  // 淡入淡出（在输出时间轴上做）
  // 增益 + 淡入淡出（顺序：先增益再淡化，见 shared/audio-filters.mjs 的说明）
  const af = buildAudioFilters({ gainDb: o.gainDb || 0, fadeIn: o.fadeIn || 0, fadeOut: o.fadeOut || 0, total: dur })
  if (af) args.push('-af', af)

  if (o.withCover !== false && fmt.cover) args.push('-c:v', 'copy', '-disposition:v', 'attached_pic')
  if (fmt.ext === 'mp3') args.push('-id3v2_version', '3')

  args.push(o.output)
  return args
}

/** 跑一次选区导出，进度按 durationSec 归一 */
export function exportClip(ffmpegPath, opts, { onProgress, onSpawn } = {}) {  return new Promise((resolve) => {
    if (!ffmpegPath || !existsSync(ffmpegPath)) return resolve({ ok: false, error: 'ffmpeg 不存在' })
    if (!existsSync(opts.input)) return resolve({ ok: false, error: '源文件不存在' })
    const args = buildClipArgs(opts)
    const proc = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    onSpawn?.({ kill: () => { try { proc.kill() } catch {} } })
    const dur = Math.max(0.01, (opts.end || 0) - (opts.start || 0))
    let err = ''
    let buf = ''
    proc.stdout.on('data', (d) => {
      buf += d.toString()
      const lines = buf.split('\n')
      buf = lines.pop() || ''
      for (const l of lines) {
        const m = /out_time_us=(\d+)/.exec(l)
        if (m) onProgress?.(Math.min(1, Number(m[1]) / 1e6 / dur))
      }
    })
    proc.stderr.on('data', (d) => (err = (err + d.toString()).slice(-800)))
    proc.on('error', (e) => resolve({ ok: false, error: String(e.message || e) }))
    proc.on('close', (code) => {
      if (code === 0 && existsSync(opts.output)) {
        onProgress?.(1)
        return resolve({ ok: true, outPath: opts.output, size: statSync(opts.output).size })
      }
      resolve({ ok: false, error: (err || `ffmpeg 退出码 ${code}`).trim().slice(0, 300) })
    })
  })
}

// 编辑轨（多段拼接）：纯函数放在 src/shared/timeline.mjs，主进程与渲染层共用同一份算法；
// ffmpeg 拼接参数在 timeline-export.mjs。这里只做统一出口，保持对外 API 不变。
export { totalDuration, deleteRange, appendSegment, removeSegment, clampTimeline } from "../../shared/timeline.mjs"
export { buildTimelineArgs, exportTimeline } from "./timeline-export.mjs"
