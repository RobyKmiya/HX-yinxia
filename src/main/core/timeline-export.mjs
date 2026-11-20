// 音匣 · 编辑轨导出（ffmpeg filter_complex 拼接）
//
// 每段一个输入，各自带 -ss/-t（输入侧快定位，DSD 也只要几百毫秒），
// 再在滤镜图里统一采样格式后 concat —— concat 要求各段参数一致，
// 不统一的话「DSD 2.8MHz + MP3 44.1k」拼一起会直接报错。
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { formatOf } from './convert.mjs'
import { totalDuration, clampTimeline } from '../../shared/timeline.mjs'
import { buildAudioFilters, RINGTONE_MAX_SEC, RINGTONE_PRESET } from '../../shared/audio-filters.mjs'

const SAMPLE_FMT = {
  flac: { 16: 's16', 24: 's32' },
  alac: { 16: 's16p', 24: 's32p' },
  wv: { 16: 's16p', 24: 's32p' },
  tta: { 16: 's16', 24: 's32' }
}

export function buildTimelineArgs(o) {
  const fmt = formatOf(o.format)
  if (!fmt) throw new Error('不支持的目标格式：' + o.format)
  const segs = (o.segments || []).filter((s) => (s.end || 0) - (s.start || 0) > 0.01)
  if (!segs.length) throw new Error('编辑轨是空的')
  const rate = o.sampleRate || 48000
  const channels = o.channels === 1 ? 1 : 2

  const args = ['-v', 'error', '-nostats', '-progress', 'pipe:1', '-y']
  for (const s of segs) {
    args.push('-ss', String(Math.max(0, s.start)), '-t', String(Math.max(0.01, s.end - s.start)), '-i', s.path)
  }

  const chains = []
  const labels = []
  segs.forEach((_, i) => {
    const lay = channels === 1 ? 'mono' : 'stereo'
    chains.push(
      '[' + i + ':a]asetpts=PTS-STARTPTS,aresample=' + rate +
        ',aformat=sample_fmts=fltp:channel_layouts=' + lay + '[a' + i + ']'
    )
    labels.push('[a' + i + ']')
  })

  const total = totalDuration(segs)
  // 拼接后再统一做增益/淡化（作用于整条成品，而不是每段各自淡）
  const af = buildAudioFilters({
    gainDb: o.gainDb || 0,
    fadeIn: o.fadeIn || 0,
    fadeOut: o.fadeOut || 0,
    total
  })
  const fadeChain = af ? ',' + af : ''

  chains.push(labels.join('') + 'concat=n=' + segs.length + ':v=0:a=1' + fadeChain + '[out]')
  args.push('-filter_complex', chains.join(';'), '-map', '[out]')

  const codec = fmt.ext === 'wav' ? (o.bitDepth === 24 ? 'pcm_s24le' : 'pcm_s16le') : fmt.codec
  args.push('-c:a', codec)
  if (fmt.lossy) {
    const br = o.bitrate || fmt.defaultBitrate
    if (fmt.vbr && o.vbr) {
      const q = br >= 320 ? 0 : br >= 256 ? 2 : br >= 192 ? 4 : 6
      args.push('-q:a', String(q))
    } else {
      args.push('-b:a', br + 'k')
    }
  }
  args.push('-ar', String(rate), '-ac', String(channels))
  if (!fmt.lossy && o.bitDepth) {
    const sf = SAMPLE_FMT[String(o.format).toLowerCase()]?.[o.bitDepth === 24 ? 24 : 16]
    if (sf) args.push('-sample_fmt', sf)
  }
  // 拼接时元数据取第一段源文件
  args.push('-map_metadata', '0')
  if (fmt.ext === 'mp3') args.push('-id3v2_version', '3')
  args.push(o.output)
  return args
}

export function exportTimeline(ffmpegPath, opts, { onProgress, onSpawn } = {}) {
  return new Promise((resolve) => {
    if (!ffmpegPath || !existsSync(ffmpegPath)) return resolve({ ok: false, error: 'ffmpeg 不存在' })
    let segs = (opts.segments || []).filter((s) => existsSync(s.path))
    if (!segs.length) return resolve({ ok: false, error: '编辑轨里没有可用片段' })
    // 铃声模板：整条截到 40 秒（截断也在核心层做，避免 UI/IPC 各拦一遍）
    if (opts.tag === RINGTONE_PRESET.tag) segs = clampTimeline(segs, RINGTONE_MAX_SEC)
    const total = totalDuration(segs)
    let args
    try {
      args = buildTimelineArgs({ ...opts, segments: segs })
    } catch (e) {
      return resolve({ ok: false, error: e.message })
    }
    const proc = spawn(ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    onSpawn?.({ kill: () => { try { proc.kill() } catch {} } })
    let err = ''
    let buf = ''
    proc.stdout.on('data', (d) => {
      buf += d.toString()
      const lines = buf.split('\n')
      buf = lines.pop() || ''
      for (const l of lines) {
        const m = /out_time_us=(\d+)/.exec(l)
        if (m && total > 0) onProgress?.(Math.min(1, Number(m[1]) / 1e6 / total))
      }
    })
    proc.stderr.on('data', (d) => (err = (err + d.toString()).slice(-800)))
    proc.on('error', (e) => resolve({ ok: false, error: String(e.message || e) }))
    proc.on('close', (code) => {
      if (code === 0 && existsSync(opts.output)) {
        onProgress?.(1)
        return resolve({ ok: true, outPath: opts.output, size: statSync(opts.output).size, duration: total, segments: segs.length })
      }
      resolve({ ok: false, error: (err || 'ffmpeg 退出码 ' + code).trim().slice(0, 300) })
    })
  })
}
