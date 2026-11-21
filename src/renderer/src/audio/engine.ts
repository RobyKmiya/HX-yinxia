// 音匣 · 播放引擎（M1 双引擎 + M6 顺序4 引擎C）
// 引擎A：Chromium 原生 <audio>（mp3/wav/flac/ogg/opus/m4a/aac），双元素预加载实现无缝播放
// 引擎B：ffmpeg→PCM(f32le)→AudioWorklet 环形缓冲（ape/wv/tta/dsf/dff/wma/aiff，以及A失败时的兜底）
// 引擎C：WASAPI 独占输出（主进程解码→侧车直出 DAC；PCM 整数直通 / DSD→DoP；EQ 不经过）
import type { TrackRow } from '../types'
import { computeHeadroomDb, dbToGain } from './headroom'

const TRY_A_FIRST = new Set(['mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a', 'aac'])
const ALWAYS_B = new Set(['ape', 'wv', 'tta', 'dsf', 'dff', 'wma', 'aiff', 'aif'])

export function engineForFormat(format: string): 'A' | 'B' {
  return TRY_A_FIRST.has((format || '').toLowerCase()) ? 'A' : 'B'
}

export function isDsdFormat(format: string): boolean {
  const f = (format || '').toLowerCase()
  return f === 'dsf' || f === 'dff'
}

// AudioWorklet 源码（blob 加载）：交错 f32 环形缓冲 + 卡拉OK级低延迟消费
// 关键不变量：count 一律按**帧**计。写入 +1/帧，消费 -1/帧。
// （旧版消费按声道 -2/帧，缓冲会被误判为空 → 实测只输出 50% 帧、一半音频块被填零，
//   听感就是「嗡嗡的碎声」。改动此处务必用 scripts/test-worklet.mjs 回归。）
const WORKLET_SRC = `
// 软限幅：阈值以下逐样本恒等（透明），过冲段温柔饱和防硬削波刺耳
const softclip = (x) => {
  const T = 0.95
  const a = 1 - T
  const ax = Math.abs(x)
  if (ax <= T) return x
  return (x > 0 ? 1 : -1) * (T + a * Math.tanh((ax - T) / a))
}
class RingFeeder extends AudioWorkletProcessor {
  constructor(){
    super()
    // sampleRate 是 AudioWorklet 全局；Node 回归里没有，兜个 48k（包络时长误差可忽略）
    this.sr = (typeof sampleRate === "number" && sampleRate > 0) ? sampleRate : 48000
    const cap = 1 << 21            // 交错样本数（= cap/2 帧，48k 下约 21 秒）
    this.cap = cap
    this.frameCap = cap >> 1
    this.buf = new Float32Array(cap)
    this.r = 0; this.w = 0; this.count = 0   // count 单位：帧
    this.gain = 1; this.playing = false; this.eof = false
    this.env = 0                             // 包络：暂停/切歌时 6ms 内降到 0，避免爆音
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
    const target = this.playing ? 1 : 0
    // 6ms 线性包络：直接硬切会在波形中途截断产生 "咔" 声（实测暂停/切歌都能听到）
    const step = 1 / (0.006 * this.sr)
    let played = 0
    if (this.env !== target || target === 1){
      const o0 = out[0], o1 = out[1]
      for (let i = 0; i < frames; i++){
        if (this.env < target) this.env = Math.min(target, this.env + step)
        else if (this.env > target) this.env = Math.max(target, this.env - step)
        if (this.count === 0) break
        if (target === 0 && this.env <= 0) break
        o0[i] = softclip(this.buf[this.r] * this.gain * this.env); this.r = (this.r + 1) % this.cap
        o1[i] = softclip(this.buf[this.r] * this.gain * this.env); this.r = (this.r + 1) % this.cap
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
  private eqInput: GainNode | null = null
  private preGain: GainNode | null = null
  private headroomDb = 0
  private eqFilters: BiquadFilterNode[] = []
  private rgGain: GainNode | null = null
  private eqBands: number[] = new Array(10).fill(0)
  private rgEnabled = false
  private volume = 0.9
  private rgDb = 0
  private rgPreamp = 0
  private worklet: AudioWorkletNode | null = null
  private workletReady: Promise<void> | null = null
  private bSamples = 0
  private bDrained = false
  private currentPath = ''
  private tickTimer: ReturnType<typeof setInterval> | null = null
  private rafId = 0
  private lastEmitAt = 0
  private pendingBSeek = 0
  /** seek 后等待新数据凑够再出声：-1 表示不在等待 */
  private awaitChunks = -1
  private awaitNeed = 1
  private autoplayAfterData = true

  engine: 'A' | 'B' | 'C' = 'A'
  playing = false
  duration = 0
  /** 引擎C 输出配置（store 在设置加载/变更时推送） */
  out: { engine: string; device: string; dop: boolean; softVolume: boolean } = {
    engine: 'auto', device: 'default', dop: true, softVolume: true
  }
  /** 引擎C 运行态（徽标/无缝衔接用） */
  cRate = 0
  cDop = false
  private cBase = 0
  private cFrames = 0
  private cWired = false
  /** 每次 play/seek 递增，用于丢弃上一条解码流的迟到数据（跨曲污染） */
  private gen = 0
  /** 诊断用：最近一次 play/seek 的发起时刻与首个真实位置变化的耗时 */
  private opAt = 0
  private opLabel = ''
  private opLatency = 0
  private firstPosAfterOp = -1
  /** 引擎B 无缝接缝后要减掉的位置基点（秒）：环形缓冲是连续的，不重置，
   *  所以用基点把「新曲目的 0 秒」对齐到接缝处，UI 才不会显示成上一首的进度。 */
  private posOffset = 0
  onTick: (pos: number, dur: number) => void = () => {}
  onEnded: (completed: boolean) => void = () => {}
  onEngineChange: (mode: 'A' | 'B' | 'C') => void = () => {}
  /** 引擎C 协商结果（徽标展示） */
  onCInfo: (info: { rate: number; container: number; bits: number; channels: number; dop: boolean; multiplier: number | null }) => void = () => {}
  /** seek 状态：true=已请求跳转但声音还没到位（引擎B 要重启解码泵，DSD 约 400ms） */
  onSeekState: (seeking: boolean) => void = () => {}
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
      // 声音链：源 → preGain(抗削波头部空间) → eqInput → EQ×10 → rgGain(ReplayGain) → gain(音量) → 出口
      this.preGain = this.ctx.createGain()
      this.eqInput = this.ctx.createGain()
      this.preGain.connect(this.eqInput)
      this.rgGain = this.ctx.createGain()
      this.rgGain.connect(this.gain)
      const freqs = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
      this.eqFilters = freqs.map((f, i) => {
        const biq = this.ctx!.createBiquadFilter()
        biq.type = i === 0 ? 'lowshelf' : i === freqs.length - 1 ? 'highshelf' : 'peaking'
        biq.frequency.value = f
        biq.Q.value = 1.1
        biq.gain.value = this.eqBands[i] || 0
        return biq
      })
      let prev: AudioNode = this.eqInput
      for (const b of this.eqFilters) {
        prev.connect(b)
        prev = b
      }
      prev.connect(this.rgGain)
      this.applyHeadroom()
    }
    if (!this.workletReady) {
      const blob = new Blob([WORKLET_SRC], { type: 'application/javascript' })
      this.workletReady = this.ctx.audioWorklet
        .addModule(URL.createObjectURL(blob))
        .then(() => {
          this.worklet = new AudioWorkletNode(this.ctx!, 'ring-feeder', { outputChannelCount: [2] })
          this.worklet.port.onmessage = (e) => this.onWorkletMsg(e.data)
          this.worklet.connect(this.preGain!)
          // 引擎B PCM 流：IPC chunk → Float32 → worklet（buffer 转移，零拷贝）
          window.yinxia.onPcm((chunk) => {
            if (!this.worklet) return
            const f32 = new Float32Array(chunk.buffer, chunk.byteOffset, chunk.byteLength >> 2)
            this.worklet.port.postMessage({ type: 'pcm', data: f32 }, [f32.buffer])
            // 刚 seek 过：等缓冲够一点再出声，否则一上来就 underrun（断续）
            if (this.awaitChunks >= 0) {
              this.awaitChunks++
              if (this.awaitChunks >= this.awaitNeed) {
                this.awaitChunks = -1
                if (this.autoplayAfterData) this.worklet.port.postMessage({ type: 'play', value: true })
              }
            }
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
      // 诊断：记录「发起 play/seek」到「真实位置开始变化」的耗时
      if (this.opAt && this.firstPosAfterOp < 0) {
        this.firstPosAfterOp = this.bSamples
        this.opLatency = Date.now() - this.opAt
        this.opAt = 0
        this.onSeekState(false)
      }
      // 回报已播帧数 → 主进程据此给 ffmpeg 背压（否则它 20 倍速灌爆环形缓冲）
      window.yinxia.ack?.(d.played)
    } else if (d.type === 'drained') {
      this.bDrained = true
    }
  }

  /** 诊断快照（CDP 验收/性能测量用，不影响播放） */
  diag() {
    return {
      engine: this.engine,
      playing: this.playing,
      position: this.position,
      duration: this.duration,
      sampleRate: this.ctx?.sampleRate || 0,
      ctxState: this.ctx?.state || 'none',
      workletReady: !!this.worklet,
      bSamples: this.bSamples,
      posOffset: this.posOffset,
      gen: this.gen,
      opLabel: this.opLabel,
      opLatencyMs: this.opLatency,
      volume: this.gain?.gain.value ?? 0,
      headroomDb: this.headroomDb,
      cRate: this.cRate,
      cBase: this.cBase,
      cFrames: this.cFrames,
      cDop: this.cDop,
      outEngine: this.out.engine
    }
  }

  private beginOp(label: string) {
    this.opLabel = label
    this.opAt = Date.now()
    this.firstPosAfterOp = -1
    this.opLatency = 0
  }

  /** 引擎A 的两个元素槽：一个在播，另一个空闲（用于预加载下一首） */
  private els: HTMLAudioElement[] = []

  private makeAudioEl(): HTMLAudioElement {
    const a = new Audio()
    a.preload = 'auto'
    const src = this.ensureCtx().createMediaElementSource(a)
    src.connect(this.preGain!)
    this.els.push(a)
    return a
  }

  /**
   * 空闲槽。**不要硬编码 elA**：无缝换轨是「播放中的元素与预加载元素互换角色」，
   * 旧实现把 elB/_elActive 换掉却留着 elA 指向已停用的那个，
   * 结果第 3 首会对着停用的元素等 canplay —— 声音没了、UI 还在显示在播。
   */
  private idleEl(): HTMLAudioElement {
    const idle = this.els.find((e) => e !== this._elActive)
    return idle || this.makeAudioEl()
  }

  private attachElHandlers(el: HTMLAudioElement) {
    el.onended = () => {
      if (this.elActive === el) this.onEnded(true)
    }
    // 解码失败统一由 playViaA 的 promise reject → play() 里兜底切引擎B，
    // 这里不再挂 onerror（两边都兜会导致同时起两个解码泵）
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
    if (this.engine === 'C') return Math.max(0, this.cBase + this.cFrames / (this.cRate || 1))
    return 0
  }

  async play(track: TrackRow, seekSec = 0): Promise<void> {
    this.gen++
    this.beginOp(seekSec > 0 ? 'play+seek' : 'play')
    this.currentPath = track.path
    this.duration = track.duration || 0
    this.posOffset = 0
    // 引擎C 优先（设置启用时）：失败自动回退 A/B，绝不让歌放不出来
    if (this.wantC(track)) {
      try {
        await this.playViaC(track, seekSec)
        return
      } catch (err) {
        console.warn('[engine] 引擎C不可用，回退 A/B:', (err as Error)?.message)
      }
    }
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

  /** 是否该尝试引擎C（设置开启 + DSD 未禁 DoP） */
  private wantC(track: TrackRow): boolean {
    if (this.out.engine !== 'C') return false
    if (isDsdFormat(track.format) && !this.out.dop) return false
    return true
  }

  /** 引擎C 播放：主进程解码→侧车独占直出。失败抛错由 play() 回退 */
  private async playViaC(track: TrackRow, seekSec: number): Promise<void> {
    this.wireC()
    // 先停掉引擎B 的解码槽（主进程 stopDecode 同时关引擎C 旧流，decodeC 随后重开）
    window.yinxia.stopDecode()
    if (this.worklet) this.worklet.port.postMessage({ type: 'play', value: false })
    if (this._elActive) {
      this._elActive.pause()
      this._elActive.removeAttribute('src')
    }
    const dop = isDsdFormat(track.format) && this.out.dop
    const res = await window.yinxia.decodeC({
      path: track.path,
      format: track.format,
      seekSec,
      rate: dop ? null : track.sampleRate ?? null,
      bits: dop ? null : track.bitDepth ?? null,
      channels: track.channels ?? null,
      dop,
      deviceId: this.out.device === 'default' ? null : this.out.device,
      volume: this.cGain()
    })
    if (!res.ok || !res.rate) throw new Error(res.reason || 'engine-c-unavailable')
    this.engine = 'C'
    this.onEngineChange('C')
    this.cRate = res.rate
    this.cDop = !!res.dop
    this.cBase = seekSec
    this.cFrames = 0
    this.bDrained = false
    this.playing = true
    this.startTick()
    this.onCInfo({
      rate: res.rate,
      container: res.container || 32,
      bits: res.bits || 0,
      channels: res.channels || 2,
      dop: this.cDop,
      multiplier: res.multiplier ?? null
    })
  }

  /** 引擎C 事件只挂一次（pos/ended 由主进程按当前流转发） */
  private wireC() {
    if (this.cWired) return
    this.cWired = true
    window.yinxia.onCPos((p) => {
      this.cFrames = p.frames
      this.cBase = (p as any).base ?? this.cBase
      if (this.engine !== 'C') return
      // 诊断：seek 发起到真实位置变化的耗时（与引擎B同口径）
      if (this.opAt && this.firstPosAfterOp < 0) {
        this.firstPosAfterOp = 1
        this.opLatency = Date.now() - this.opAt
        this.opAt = 0
        this.onSeekState(false)
      }
    })
    window.yinxia.onCEnded((p) => {
      if (this.engine !== 'C') return
      this.playing = false
      this.onEnded(p.code === 0)
    })
  }

  private async playViaA(track: TrackRow, seekSec: number): Promise<void> {
    const ctx = this.ensureCtx()
    if (this.worklet) this.worklet.port.postMessage({ type: 'play', value: false })
    this.engine = 'A'
    this.onEngineChange('A')
    const el = this.idleEl()
    this._elActive = el
    this.attachElHandlers(el)
    el.src = fileUrl(track.path)
    await new Promise<void>((resolve, reject) => {
      let done = false
      const ok = () => {
        if (done) return
        done = true
        cleanup()
        resolve()
      }
      const bad = () => {
        if (done) return
        done = true
        cleanup()
        reject(new Error('audio load error'))
      }
      const cleanup = () => {
        el.removeEventListener('canplay', ok)
        el.removeEventListener('loadeddata', ok)
        el.removeEventListener('error', bad)
      }
      el.addEventListener('canplay', ok)
      // 有些短 wav/opus 只发 loadeddata 不发 canplay，两个都接住，别再无谓地干等
      el.addEventListener('loadeddata', ok)
      el.addEventListener('error', bad)
      setTimeout(() => { if (!done && el.readyState >= 2) ok() }, 1200)
      el.load()
    })
    if (seekSec > 0) el.currentTime = seekSec
    await ctx.resume()
    await el.play()
    this.playing = true
    this.startTick()
  }

  private async playViaB(path: string, seekSec: number, force = false, autoplay = true): Promise<void> {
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

    // 关键：先静音 + 清缓冲，再启动解码泵。
    // 旧实现是「等 decode 返回才 reset」，这期间 worklet 仍会把环形缓冲里上一段音频
    // （旧位置的尾巴）继续放出去 —— 实测 seek 后还能听到约 0.3~0.5 秒的错误位置。
    const baseFrames = seekSec > 0 ? Math.round(seekSec * ctx.sampleRate) : 0
    this.worklet!.port.postMessage({ type: 'play', value: false })
    this.worklet!.port.postMessage({ type: 'reset', base: baseFrames })
    this.bSamples = baseFrames
    this.bDrained = false
    this.awaitChunks = 0
    this.awaitNeed = seekSec > 0 ? 2 : 1 // seek 要等两包（≈170ms）再出声，避免一上来就 underrun
    this.autoplayAfterData = autoplay

    const res = await window.yinxia.decode({
      path,
      format: path.split('.').pop() || '',
      sampleRate: ctx.sampleRate,
      seekSec,
      force
    })
    if (!res.ok) throw new Error(res.reason || 'decode failed')
    this.worklet!.port.postMessage({ type: 'gain', value: 1 }) // 音量由链上 gain 节点统一施加（旧版双重乘）
    await ctx.resume()
    this.playing = autoplay
    this.startTick()
  }

  private startViaB(path: string, seekSec: number, autoplay = true) {
    void this.playViaB(path, seekSec, true, autoplay)
  }

  /** 引擎A 预加载下一曲到空闲槽（无缝衔接） */
  preloadNext(track: TrackRow | null) {
    if (!track || engineForFormat(track.format) !== 'A') return
    const idle = this.idleEl()
    if (idle.src === fileUrl(track.path)) return
    idle.src = fileUrl(track.path)
    idle.load()
  }

  /** 引擎A 无缝切换到预加载好的空闲槽 */
  async swapToPreloaded(track: TrackRow): Promise<void> {
    const next = this.idleEl()
    if (!next.src) return this.play(track)
    const ctx = this.ensureCtx()
    const old = this._elActive
    this._elActive = next
    if (old) {
      old.pause()
      old.removeAttribute('src')
    }
    this.attachElHandlers(next)
    this.currentPath = track.path
    this.duration = track.duration || 0
    await ctx.resume()
    await next.play()
    this.playing = true
  }

  pause() {
    this.playing = false
    if (this.engine === 'A' && this._elActive) this._elActive.pause()
    else if (this.engine === 'C') window.yinxia.cControl({ action: 'pause' })
    else if (this.worklet) this.worklet.port.postMessage({ type: 'play', value: false })
  }

  async resume(): Promise<void> {
    if (this.engine === 'A' && this._elActive) {
      await this._elActive.play()
    } else if (this.engine === 'C') {
      window.yinxia.cControl({ action: 'resume' })
    } else if (this.worklet) {
      this.worklet.port.postMessage({ type: 'play', value: true })
      await this.ensureCtx().resume()
    }
    this.playing = true
  }

  setVolume(v: number) {
    this.volume = v
    if (this.gain) this.gain.gain.value = v
    this.pushCVolume()
  }

  /** 设置输出配置（store 在设置加载/变更时调用） */
  setOutput(cfg: { engine?: string; device?: string; dop?: boolean; softVolume?: boolean } | undefined) {
    if (!cfg) return
    this.out = { ...this.out, ...cfg }
    this.pushCVolume()
  }

  /** 软件增益 = 音量 × ReplayGain（独占模式下由侧车整数施加；DoP/直通模式不施加） */
  private cGain(): number {
    if (!this.out.softVolume || this.cDop) return 1
    const rgFactor = this.rgEnabled ? Math.pow(10, (this.rgDb + this.rgPreamp) / 20) : 1
    // 独占模式钳到 ≤1.0：侧车整数路径没有浮点余量，>1 的增益在响段必硬削波
    return Math.max(0, Math.min(1, this.volume * rgFactor))
  }

  private pushCVolume() {
    if (this.engine !== 'C') return
    window.yinxia.cControl({ action: 'volume', value: this.cGain() })
  }

  /** 抗削波头部空间：EQ 正增益 / RG 正增益取大者 → preGain 负补偿（引擎A/B 通用） */
  private applyHeadroom() {
    if (!this.ctx || !this.preGain) return
    const need = computeHeadroomDb(this.eqBands, this.rgEnabled, this.rgDb, this.rgPreamp)
    this.headroomDb = need
    const g = dbToGain(-need)
    this.preGain.gain.setTargetAtTime(g, this.ctx.currentTime, 0.05)
  }

  /** 10 段 EQ（dB，-12~+12），频点 31Hz~16kHz */
  setEQ(bands: number[]) {
    if (bands.length !== 10) return
    this.eqBands = bands.map((b) => Math.max(-12, Math.min(12, b || 0)))
    if (!this.ctx) return
    const now = this.ctx.currentTime
    this.eqFilters.forEach((f, i) => f.gain.setTargetAtTime(this.eqBands[i], now, 0.05))
    this.applyHeadroom()
  }

  getEQ(): number[] {
    return [...this.eqBands]
  }

  /** ReplayGain：db 为该曲建议增益；enabled=false 时链路直通 */
  setReplayGain(enabled: boolean, db: number, preamp = 0) {
    this.rgEnabled = enabled
    this.rgDb = db || 0
    this.rgPreamp = preamp
    if (this.rgGain) {
      const factor = enabled ? Math.pow(10, (this.rgDb + this.rgPreamp) / 20) : 1
      this.rgGain.gain.value = Math.max(0.01, Math.min(8, factor))
    }
    this.applyHeadroom()
  }

  seek(sec: number) {
    this.gen++
    this.beginOp('seek')
    this.onSeekState(true) // 让 UI 显示「跳转中」，别假装已经到位
    if (this.engine === 'A' && this._elActive) {
      // 引擎A 是原生元素，直接改 currentTime；播放在下一帧就接上
      this._elActive.currentTime = sec
    } else if (this.engine === 'C') {
      // 引擎C：主进程 flush 侧车缓冲 + 重启解码泵（位置事件带新 base）
      this.cBase = sec
      this.cFrames = 0
      window.yinxia.cControl({ action: 'seek', value: sec })
    } else if (this.currentPath) {
      // 引擎B 要重启解码泵（DSD 约 400ms）；暂停状态跳转不应自己开始播
      this.startViaB(this.currentPath, sec, this.playing)
    } else {
      this.onSeekState(false)
    }
  }

  stopAll() {
    this.stopTick()
    this.playing = false
    window.yinxia.stopDecode() // 主进程同时停引擎B 泵与引擎C 泵/独占流
    if (this._elActive) {
      this._elActive.pause()
      this._elActive.removeAttribute('src')
    }
    if (this.worklet) this.worklet.port.postMessage({ type: 'play', value: false })
    if (this.engine === 'C') {
      this.cFrames = 0
      this.cBase = 0
    }
  }

  private startTick() {
    if (this.tickTimer || this.rafId) return
    // rAF 跟着显示器刷新（约 60fps）：进度条、桌面歌词、迷你窗才跟得上耳朵。
    // 旧实现是 200ms 定时器（5Hz），拖动/跳转后 UI 要等最多 200ms 才反映，
    // 而且引擎A 明明 0ms 就跳好了，看起来却像「卡了一下」。
    const loop = () => {
      if (!this.rafId && !this.tickTimer) return
      // 封顶 60fps：这块屏是 120Hz，满速重渲染进度条纯属浪费 CPU
      const now = performance.now()
      if (now - this.lastEmitAt >= 15) {
        this.lastEmitAt = now
        this.emitTick()
      }
      this.rafId = requestAnimationFrame(loop)
    }
    this.rafId = requestAnimationFrame(loop)
    // 兜底：窗口最小化时 rAF 被挂起，靠 8Hz 定时器维持歌词/无缝衔接的逻辑
    this.tickTimer = setInterval(() => {
      if (document.hidden) this.emitTick()
    }, 125)
  }

  private emitTick() {
    const pos = this.position
    if (this.opAt && this.engine === 'A' && pos > 0) {
      this.opLatency = Date.now() - this.opAt
      this.opAt = 0
      this.onSeekState(false)
    }
    this.onTick(pos, this.duration)
    // 引擎B 自然播完（解码流已排空）
    if (this.engine === 'B' && this.bDrained && this.playing) {
      this.bDrained = false
      this.playing = false
      this.onEnded(true)
    }
  }

  private stopTick() {
    if (this.tickTimer) {
      clearInterval(this.tickTimer)
      this.tickTimer = null
    }
    if (this.rafId) {
      cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
  }
}

export const engine = new PlayerEngine()
