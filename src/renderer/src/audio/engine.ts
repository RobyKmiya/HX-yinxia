// 音匣 · 双播放引擎（M1）
// 引擎A：Chromium 原生 <audio>（mp3/wav/flac/ogg/opus/m4a/aac），双元素预加载实现无缝播放
// 引擎B：ffmpeg→PCM(f32le)→AudioWorklet 环形缓冲（ape/wv/tta/dsf/dff/wma/aiff，以及A失败时的兜底）
import type { TrackRow } from '../types'

const TRY_A_FIRST = new Set(['mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a', 'aac'])
const ALWAYS_B = new Set(['ape', 'wv', 'tta', 'dsf', 'dff', 'wma', 'aiff', 'aif'])

export function engineForFormat(format: string): 'A' | 'B' {
  return TRY_A_FIRST.has((format || '').toLowerCase()) ? 'A' : 'B'
}

// AudioWorklet 源码（blob 加载）：交错 f32 环形缓冲 + 卡拉OK级低延迟消费
// 关键不变量：count 一律按**帧**计。写入 +1/帧，消费 -1/帧。
// （旧版消费按声道 -2/帧，缓冲会被误判为空 → 实测只输出 50% 帧、一半音频块被填零，
//   听感就是「嗡嗡的碎声」。改动此处务必用 scripts/test-worklet.mjs 回归。）
const WORKLET_SRC = `
class RingFeeder extends AudioWorkletProcessor {
  constructor(){
    super()
    const cap = 1 << 21            // 交错样本数（= cap/2 帧，48k 下约 21 秒）
    this.cap = cap
    this.frameCap = cap >> 1
    this.buf = new Float32Array(cap)
    this.r = 0; this.w = 0; this.count = 0   // count 单位：帧
    this.gain = 1; this.playing = false; this.eof = false
    this.played = 0; this.lastPosPost = 0
    this.port.onmessage = (e) => {
      const d = e.data
      if (d.type === 'pcm') this.write(d.data)
      else if (d.type === 'eof') this.eof = true
      else if (d.type === 'reset') {
        this.r = this.w = this.count = 0; this.eof = false
        this.played = d.base || 0; this.lastPosPost = this.played
      }
      else if (d.type === 'gain') this.gain = d.value
      else if (d.type === 'play') this.playing = d.value
    }
  }
  write(f32){
    const n = f32.length >> 1               // 帧数
    if (n <= 0) return
    if (this.count + n > this.frameCap) return  // 真满了才丢，避免读头写头错位
    for (let i = 0; i < n; i++){
      this.buf[this.w] = f32[i * 2]; this.w = (this.w + 1) % this.cap
      this.buf[this.w] = f32[i * 2 + 1]; this.w = (this.w + 1) % this.cap
      this.count++
    }
  }
  process(_inputs, outputs){
    const out = outputs[0]
    const frames = out[0].length
    let played = 0
    if (this.playing){
      const o0 = out[0], o1 = out[1]
      for (let i = 0; i < frames; i++){
        if (this.count === 0) break
        o0[i] = this.buf[this.r] * this.gain; this.r = (this.r + 1) % this.cap
        o1[i] = this.buf[this.r] * this.gain; this.r = (this.r + 1) % this.cap
        this.count--
        played++
      }
      this.played += played
    }
    for (let c = 0; c < out.length; c++){
      if (played < frames) {
        const o = out[c]
        for (let i = played; i < frames; i++) o[i] = 0
      }
    }
    if (this.played - this.lastPosPost >= 4096){
      this.port.postMessage({ type: 'pos', played: this.played })
      this.lastPosPost = this.played
    }
    if (this.eof && this.count === 0){
      this.port.postMessage({ type: 'drained', played: this.played })
      this.eof = false
    }
    return true
  }
}
registerProcessor('ring-feeder', RingFeeder)
`

function fileUrl(path: string) {
  const norm = path.replace(/\\/g, '/')
  return 'file:///' + encodeURI(norm).replace(/#/g, '%23')
}

export class PlayerEngine {
  private ctx: AudioContext | null = null
  private gain: GainNode | null = null
  private elA: HTMLAudioElement | null = null
  private elB: HTMLAudioElement | null = null
  private srcA: MediaElementAudioSourceNode | null = null
  private srcB: MediaElementAudioSourceNode | null = null
  private worklet: AudioWorkletNode | null = null
  private workletReady: Promise<void> | null = null
  private bSamples = 0
  private bDrained = false
  private currentPath = ''
  private tickTimer: ReturnType<typeof setInterval> | null = null
  private pendingBSeek = 0
  private aFallbackTried = false

  engine: 'A' | 'B' = 'A'
  playing = false
  duration = 0
  /** 引擎B 无缝接缝后要减掉的位置基点（秒）：环形缓冲是连续的，不重置，
   *  所以用基点把「新曲目的 0 秒」对齐到接缝处，UI 才不会显示成上一首的进度。 */
  private posOffset = 0
  onTick: (pos: number, dur: number) => void = () => {}
  onEnded: (completed: boolean) => void = () => {}
  onEngineChange: (mode: 'A' | 'B') => void = () => {}
  /** 引擎B 无缝接缝发生时回调（已在播下一首，只需更新元数据，别碰 worklet） */
  onGapless: (path: string) => void = () => {}

  /** 渲染层音频上下文采样率（预解码必须与之一致） */
  get sampleRate(): number {
    return this.ctx?.sampleRate || 48000
  }

  private ensureCtx(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext()
      this.gain = this.ctx.createGain()
      this.gain.connect(this.ctx.destination)
    }
    if (!this.workletReady) {
      const blob = new Blob([WORKLET_SRC], { type: 'application/javascript' })
      this.workletReady = this.ctx.audioWorklet
        .addModule(URL.createObjectURL(blob))
        .then(() => {
          this.worklet = new AudioWorkletNode(this.ctx!, 'ring-feeder', { outputChannelCount: [2] })
          this.worklet.port.onmessage = (e) => this.onWorkletMsg(e.data)
          this.worklet.connect(this.gain!)
          // 引擎B PCM 流：IPC chunk → Float32 → worklet（buffer 转移，零拷贝）
          window.yinxia.onPcm((chunk) => {
            if (!this.worklet) return
            const f32 = new Float32Array(chunk.buffer, chunk.byteOffset, chunk.byteLength >> 2)
            this.worklet.port.postMessage({ type: 'pcm', data: f32 }, [f32.buffer])
          })
          window.yinxia.onDecodeEnd((info) => {
            if (info && info.code !== 0) {
              // 解码失败：按未播完结束，让 store 决定是否切下一曲
              if (this.playing) {
                this.playing = false
                this.onEnded(false)
              }
            } else {
              this.worklet?.port.postMessage({ type: 'eof' })
            }
          })
          // 无缝接缝：主进程已把下一首的 PCM 续进同一个环形缓冲
          window.yinxia.onGapless((p) => {
            if (!p || !p.path) return
            this.posOffset = this.ctx ? this.bSamples / this.ctx.sampleRate : 0
            this.bDrained = false
            this.currentPath = p.path
            this.onGapless(p.path)
          })
        })
    }
    return this.ctx
  }

  private onWorkletMsg(d: any) {
    if (d.type === 'pos') {
      // played 自带 seek 基点且单调递增（reset 时归到 base），直接赋值即可；
      // 用 max 会让「往回拖进度条」后位置卡住不动。
      this.bSamples = d.played
      // 回报已播帧数 → 主进程据此给 ffmpeg 背压（否则它 20 倍速灌爆环形缓冲）
      window.yinxia.ack?.(d.played)
    } else if (d.type === 'drained') {
      this.bDrained = true
    }
  }

  private el(el: HTMLAudioElement | null): HTMLAudioElement {
    if (!el) throw new Error('no element')
    return el
  }

  private makeAudioEl(which: 'A' | 'B'): HTMLAudioElement {
    const a = new Audio()
    a.preload = 'auto'
    const src = this.ensureCtx().createMediaElementSource(a)
    src.connect(this.gain!)
    if (which === 'A') {
      this.elA = a
      this.srcA = src
    } else {
      this.elB = a
      this.srcB = src
    }
    return a
  }

  private attachElHandlers(el: HTMLAudioElement) {
    el.onended = () => {
      if (this.elActive === el) this.onEnded(true)
    }
    el.onerror = () => {
      // 引擎A 解码失败（如 alac/aiff）→ 引擎B 兜底
      if (this.elActive === el && this.currentPath && !this.aFallbackTried) {
        this.aFallbackTried = true
        this.startViaB(this.currentPath, el.currentTime || 0)
      }
    }
  }

  private get elActive(): HTMLAudioElement | null {
    return this._elActive
  }
  private set elActive(v: HTMLAudioElement | null) {
    this._elActive = v
  }
  private _elActive: HTMLAudioElement | null = null

  get position(): number {
    if (this.engine === 'A' && this._elActive) return this._elActive.currentTime
    if (this.engine === 'B' && this.ctx) return Math.max(0, this.bSamples / this.ctx.sampleRate - this.posOffset)
    return 0
  }

  async play(track: TrackRow, seekSec = 0): Promise<void> {
    this.currentPath = track.path
    this.duration = track.duration || 0
    this.aFallbackTried = false
    this.posOffset = 0
    const want = engineForFormat(track.format)
    this.stopAll()
    if (want === 'A') {
      try {
        await this.playViaA(track, seekSec)
        return
      } catch (err) {
        console.warn('[engine] 引擎A失败，转引擎B:', track.format, err && err.message)
      }
    }
    await this.playViaB(track.path, seekSec, true)
  }

  private async playViaA(track: TrackRow, seekSec: number): Promise<void> {
    const ctx = this.ensureCtx()
    if (this.worklet) this.worklet.port.postMessage({ type: 'play', value: false })
    this.engine = 'A'
    this.onEngineChange('A')
    if (!this.elA) this.makeAudioEl('A')
    const el = this.elA!
    this._elActive = el
    this.attachElHandlers(el)
    el.src = fileUrl(track.path)
    await new Promise<void>((resolve, reject) => {
      el.oncanplay = () => resolve()
      el.onerror = () => reject(new Error('audio load error'))
      el.load()
    })
    if (seekSec > 0) el.currentTime = seekSec
    await ctx.resume()
    await el.play()
    this.playing = true
    this.startTick()
  }

  private async playViaB(path: string, seekSec: number, force = false): Promise<void> {
    const ctx = this.ensureCtx()
    await this.workletReady
    if (this._elActive) {
      this._elActive.pause()
      this._elActive.removeAttribute('src')
    }
    this.engine = 'B'
    this.onEngineChange('B')
    this.pendingBSeek = seekSec
    this.posOffset = 0
    const res = await window.yinxia.decode({
      path,
      format: path.split('.').pop() || '',
      sampleRate: ctx.sampleRate,
      seekSec,
      force
    })
    if (!res.ok) throw new Error(res.reason || 'decode failed')
    const baseFrames = seekSec > 0 ? Math.round(seekSec * ctx.sampleRate) : 0
    this.worklet!.port.postMessage({ type: 'reset', base: baseFrames })
    this.worklet!.port.postMessage({ type: 'gain', value: this.gain!.gain.value })
    this.bSamples = baseFrames
    this.bDrained = false
    this.worklet!.port.postMessage({ type: 'play', value: true })
    await ctx.resume()
    this.playing = true
    this.startTick()
  }

  private startViaB(path: string, seekSec: number) {
    void this.playViaB(path, seekSec, true)
  }

  /** 引擎A 预加载下一曲（无缝衔接） */
  preloadNext(track: TrackRow | null) {
    if (!track || engineForFormat(track.format) !== 'A') return
    if (!this.elB) this.makeAudioEl('B')
    const idle = this.elB!
    if (idle.src === fileUrl(track.path)) return
    idle.src = fileUrl(track.path)
    idle.load()
  }

  /** 引擎A 无缝切换到预加载元素 */
  async swapToPreloaded(track: TrackRow): Promise<void> {
    if (!this.elB || !this.elB.src) return this.play(track)
    const ctx = this.ensureCtx()
    const old = this._elActive
    this._elActive = this.elB
    this.elB = old
    if (old) old.removeAttribute('src')
    this.attachElHandlers(this._elActive!)
    this.currentPath = track.path
    this.duration = track.duration || 0
    await ctx.resume()
    await this._elActive!.play()
    this.playing = true
  }

  pause() {
    this.playing = false
    if (this.engine === 'A' && this._elActive) this._elActive.pause()
    else if (this.worklet) this.worklet.port.postMessage({ type: 'play', value: false })
  }

  async resume(): Promise<void> {
    if (this.engine === 'A' && this._elActive) {
      await this._elActive.play()
    } else if (this.worklet) {
      this.worklet.port.postMessage({ type: 'play', value: true })
      await this.ensureCtx().resume()
    }
    this.playing = true
  }

  setVolume(v: number) {
    if (this.gain) this.gain.gain.value = v
  }

  seek(sec: number) {
    if (this.engine === 'A' && this._elActive) {
      this._elActive.currentTime = sec
    } else if (this.currentPath) {
      this.startViaB(this.currentPath, sec)
    }
  }

  stopAll() {
    this.stopTick()
    this.playing = false
    window.yinxia.stopDecode()
    if (this._elActive) {
      this._elActive.pause()
      this._elActive.removeAttribute('src')
    }
    if (this.worklet) this.worklet.port.postMessage({ type: 'play', value: false })
  }

  private startTick() {
    if (this.tickTimer) return
    this.tickTimer = setInterval(() => {
      const pos = this.position
      this.onTick(pos, this.duration)
      // 引擎B 自然播完（解码流已排空）
      if (this.engine === 'B' && this.bDrained && this.playing) {
        this.bDrained = false
        this.playing = false
        this.onEnded(true)
      }
    }, 200)
  }

  private stopTick() {
    if (this.tickTimer) {
      clearInterval(this.tickTimer)
      this.tickTimer = null
    }
  }
}

export const engine = new PlayerEngine()
