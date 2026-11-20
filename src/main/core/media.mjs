// 音匣 · 引擎B 解码泵（M1）：ffmpeg 子进程 → PCM(f32le) → 渲染层
// 不依赖 electron，可独立测试。DSD 无 dsd2pcm 滤镜的构建走滤波链降频。
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

const ENGINE_B_FORMATS = new Set(['ape', 'wv', 'tta', 'dsf', 'dff', 'wma', 'aiff', 'aif'])
const DSD_FORMATS = new Set(['dsf', 'dff'])

export function needsEngineB(format) {
  return ENGINE_B_FORMATS.has((format || '').toLowerCase())
}

/**
 * 构造 ffmpeg 解码参数。targetRate 必须等于渲染层 AudioContext 采样率。
 * DSD：ffmpeg 解出 DSD 字节流（u8，无 dsd2pcm 滤镜），用 highpass 去 DC + 低通 + 重采样降为 PCM。
 *
 * seek 必须放在 -i **之前**（输入侧快定位）。放在 -i 之后是「解码丢弃」式定位：
 * 实测 165MB 的 DSD 跳到 238.9s 要 10580ms 才出第一个 PCM 包（听感是拖进度条后卡住十秒），
 * 挪到输入侧后 630ms 就出包。
 */
export function buildDecodeArgs(path, targetRate, { seekSec = 0 } = {}) {
  const ext = (path.split('.').pop() || '').toLowerCase()
  const filters = DSD_FORMATS.has(ext)
    ? `highpass=f=20,lowpass=f=22000,aresample=${targetRate}:first_pts=0`
    : `aresample=${targetRate}:first_pts=0`
  const seek = seekSec > 0 ? ['-ss', String(seekSec)] : []
  // 探针收窄只用在「从头播」的情况：实测 165MB 的 DSF 首包 1069ms → 425ms，
  // 且按 wav/flac/wv/m4a/wma/aiff/ogg/opus/tta/mp3/dsf 逐格式比对，
  // 解码结果 RMS 与字节数与默认完全一致。
  // ⚠️ seek 时**不能**收窄：DSF 需要索引才能定位，64k 探针下跳到 238.9s 会直接 EOF（0 字节）。
  const probe =
    seekSec > 0 ? [] : ['-probesize', '65536', '-analyzeduration', '0']
  return [
    '-v', 'error',
    ...probe,
    ...seek,
    '-i', path,
    '-map', '0:a:0',
    '-af', filters,
    '-ac', '2', // worklet 固定按交错立体声消费
    '-f', 'f32le',
    '-acodec', 'pcm_f32le',
    '-'
  ]
}

/**
 * 启动解码泵。onChunk(Buffer) 回调（不要保存引用，用完即弃）；
 * onEnd({code, stderr}) 在 ffmpeg 退出时回调。
 * 返回 { kill(), proc }：proc 必须暴露出去——调用方要靠 proc.stdout.pause()/resume()
 * 做背压（ffmpeg 解 DSD 能跑 20~30 倍速，不压住会把渲染层环形缓冲灌爆）。
 */
export function startDecodePump(ffmpegPath, path, targetRate, onChunk, onEnd, { seekSec = 0 } = {}) {
  if (!existsSync(ffmpegPath)) {
    onEnd?.({ code: -1, stderr: 'ffmpeg.exe 不存在' })
    return { kill() {}, proc: null }
  }
  const proc = spawn(ffmpegPath, buildDecodeArgs(path, targetRate, { seekSec }), {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let stderrTail = ''
  proc.stderr.on('data', (d) => {
    stderrTail = (stderrTail + d.toString()).slice(-2000)
  })
  proc.stdout.on('data', (chunk) => onChunk?.(chunk))
  const finish = (code) => {
    onEnd?.({ code, stderr: stderrTail })
  }
  proc.on('close', (code) => finish(code))
  proc.on('error', (err) => finish(-1, (stderrTail = String(err.message || err))))
  return {
    kill: () => {
      try {
        proc.kill()
      } catch {}
    },
    proc
  }
}

/**
 * 用 ffmpeg 解析时长（DB 缺 duration 时兜底，如某些 DSD/WMA/TTA）。
 * 快路：只读头信息拿 `Duration:`，不解码——实测 8 分钟 DSF 469ms；
 * 慢路：头里没有时长（流式/非常规容器）才整曲解码读 `time=`——同一个文件要 33257ms，
 * 所以一定要先走快路，否则「点了曲目要等三十秒才响」。
 */
export function probeDuration(ffmpegPath, path) {
  return new Promise((resolve) => {
    if (!ffmpegPath || !existsSync(ffmpegPath)) return resolve(null)

    const parseDurationLine = (text) => {
      const m = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
      if (!m) return null
      const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
      return Number.isFinite(sec) && sec > 0 ? sec : null
    }

    // 快路：ffmpeg -i 只打印输入信息就退出（会以 code 1 结束，属正常）
    const fast = spawn(ffmpegPath, ['-hide_banner', '-i', path], { windowsHide: true })
    let head = ''
    fast.stderr.on('data', (d) => (head += d.toString()))
    fast.on('error', () => resolve(null))
    fast.on('close', () => {
      const quick = parseDurationLine(head)
      if (quick) return resolve(quick)

      // 慢路：整曲解码，读最后一个 time=
      const p = spawn(ffmpegPath, ['-v', 'info', '-i', path, '-f', 'null', '-'], { windowsHide: true })
      let err = ''
      p.stderr.on('data', (d) => (err += d.toString()))
      p.on('close', () => {
        const times = [...err.matchAll(/time=(\d+):(\d+):(\d+\.\d+)/g)]
        const last = times[times.length - 1]
        resolve(last ? Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]) : null)
      })
      p.on('error', () => resolve(null))
    })
  })
}
