// 音匣 · 引擎C 管理器（M6 顺序4）：WASAPI 独占输出
// 职责：侧车进程生命周期 / 解码泵（PCM=ffmpeg 整数直通；DSD=DSF 直读 DoP 打包）/
//       无缝接缝（攒块+流续接，标记相位对齐）/ IPC 事件转发。
// 不依赖 electron（IPC 在 index.ts 接线），可独立测试（scripts/test-engine-c.mjs）。
//
// 协议与 native/yinxia-wasapi 成对：stdin [u8 type][u32 LE len][payload]，
// 0x01=控制 JSON，0x02=音频块；stdout JSON 行。改动任一侧必须同步跑
// scripts/test-sidecar.mjs + scripts/test-engine-c.mjs。
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { once } from 'node:events'
import { parseFile } from 'music-metadata'
import { parseDsf, startDsfBytePump, DoPPacker, dopCarrier, dsdMultiplier, isDsd } from './dop.mjs'

const F_CMD = 1
const F_PCM = 2

const OPEN_TIMEOUT_MS = 8000
const PREROLL_MAX_BYTES = 4 * 1024 * 1024 // 接缝预攒上限（≈6 秒 176.4k DoP）
const VOL_MAX = 4

function frame(type, payload) {
  const b = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
  const h = Buffer.alloc(5)
  h[0] = type
  h.writeUInt32LE(b.length, 1)
  return Buffer.concat([h, b])
}

/** 独占解码参数：整数 PCM 直通（不 aresample、不动声道数——bit-perfect 原则）。
 *  DSD 滤波链/重采样只在引擎B 用；这里协商失败就让主流程回退引擎B。 */
export function buildExclusiveArgs(path, container, { seekSec = 0 } = {}) {
  const codec = { 16: 'pcm_s16le', 24: 'pcm_s24le', 32: 'pcm_s32le' }[container] || 'pcm_s24le'
  const fmt = { 16: 's16le', 24: 's24le', 32: 's32le' }[container] || 's24le'
  const seek = seekSec > 0 ? ['-ss', String(seekSec)] : []
  return [
    '-v', 'error',
    '-probesize', '65536',
    '-analyzeduration', '0',
    ...seek,
    '-i', path,
    '-map', '0:a:0',
    '-f', fmt,
    '-acodec', codec,
    '-'
  ]
}

/** 无损源位深归一：8bit→16（无损左移），>32→32，有损/未知→24（f32 解码后够 24bit 精度） */
export function decideBits({ lossless, bits }) {
  if (!lossless) return 24
  if (!bits || bits < 16) return 16
  return Math.min(32, bits)
}

export class EngineC {
  constructor({ ffmpegPath, sidecarPath, log = () => {}, notify = () => {} }) {
    this.ffmpegPath = ffmpegPath
    this.sidecarPath = sidecarPath
    this.log = log
    this.notify = notify // (channel, payload) => void，转发给渲染层
    this.proc = null
    this.lineAcc = ''
    this.pendingOpen = null
    this.pendingCalls = new Map() // 'list' | 'formats:<id>' → {resolve}
    this.stream = null // { rate, container, channels, dop, blockalign, multiplier? }
    this.pump = null // { kind, kill(), proc? }
    this.chainSlot = null
    this.currentPath = ''
    this.currentDsf = null
    this.packer = null
    this.baseSec = 0
    this.sentAudioBytes = 0 // 自 open 起送入侧车的音频字节（不含帧头）
    this.lastRenderedFrames = 0
    this.stderrTail = ''
    this.endedSent = false
    this.pausedC = false
    this.watchdog = null
  }

  // ---------------- 侧车进程 ----------------
  async ensure() {
    if (this.proc) return
    if (!this.sidecarPath || !existsSync(this.sidecarPath)) {
      throw new Error('sidecar-missing')
    }
    const proc = spawn(this.sidecarPath, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    this.proc = proc
    this.stderrTail = ''
    proc.stderr.on('data', (d) => { this.stderrTail = (this.stderrTail + d.toString()).slice(-65536) })
    proc.stdout.on('data', (d) => this.onSidecarData(d))
    // 背压放行：侧车 stdin 排空后恢复当前泵的 ffmpeg（泵切换后自然指向新泵）
    proc.stdin.on('drain', () => {
      const p = this.pump
      if (p?.proc?.stdout?.isPaused?.()) p.proc.stdout.resume()
    })
    proc.on('exit', () => {
      if (this.proc === proc) {
        this.proc = null
        this.stream = null
        this.killPumps()
        if (this.pendingOpen) {
          const p = this.pendingOpen
          this.pendingOpen = null
          p.reject(new Error('sidecar-exited'))
        }
      }
    })
    // 等 ready（3 秒超时）
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('sidecar-start-timeout')), 3000)
      this.pendingReady = (ev) => { clearTimeout(t); resolve() }
      proc.once('close', () => { clearTimeout(t); reject(new Error('sidecar-start-failed')) })
    })
  }

  onSidecarData(d) {
    this.lineAcc += d.toString()
    let idx
    while ((idx = this.lineAcc.indexOf('\n')) >= 0) {
      const line = this.lineAcc.slice(0, idx).trim()
      this.lineAcc = this.lineAcc.slice(idx + 1)
      if (!line) continue
      let ev
      try { ev = JSON.parse(line) } catch { continue }
      if (this.pendingReady && ev.ev === 'ready') { const f = this.pendingReady; this.pendingReady = null; f(ev) }
      this.dispatch(ev)
    }
  }

  dispatch(ev) {
    switch (ev.ev) {
      case 'opened': {
        this.stream = {
          rate: ev.rate,
          container: ev.container,
          bits: ev.bits,
          channels: ev.channels,
          blockalign: ev.channels * (ev.container / 8),
          dop: !!ev.dop
        }
        this.sentAudioBytes = 0
        this.lastRenderedFrames = 0
        this.endedSent = false
        if (this.pendingOpen) {
          const p = this.pendingOpen
          this.pendingOpen = null
          p.resolve(ev)
        }
        break
      }
      case 'position': {
        this.lastRenderedFrames = ev.frames
        this.armWatchdog() // 喂狗：位置在流 = 设备活着
        if (this.stream && !this.endedSent) {
          // base = seek/接缝后的曲目起点（秒），渲染层 position = base + frames/rate
          this.notify('player:c-pos', { frames: ev.frames, rate: this.stream.rate, base: this.baseSec })
        }
        break
      }
      case 'drained': {
        // 自然播完：通知渲染层推进（接缝续流时不会走到这——侧车在 eof 前收到新数据会撤回）
        this.disarmWatchdog()
        if (this.stream && !this.endedSent) {
          this.endedSent = true
          this.notify('player:c-ended', { code: 0 })
        }
        break
      }
      case 'error': {
        if (ev.phase === 'open' && this.pendingOpen) {
          const p = this.pendingOpen
          this.pendingOpen = null
          p.reject(new Error(ev.code || 'open-failed'))
        } else if (ev.phase === 'render') {
          // 设备失效：按异常结束
          this.log(`engineC: 渲染错误 ${ev.message}`)
          this.killPumps()
          if (this.stream && !this.endedSent) {
            this.endedSent = true
            this.notify('player:c-ended', { code: -1, stderr: ev.message })
          }
        } else {
          this.log(`engineC: ${ev.phase} 错误 ${ev.code} ${ev.message || ''}`)
        }
        break
      }
      case 'underrun': {
        this.log(`engineC: 欠载 ×${ev.count}`)
        break
      }
      case 'closed': {
        this.stream = null
        break
      }
      case 'devices': {
        const p = this.pendingCalls.get('list')
        if (p) { this.pendingCalls.delete('list'); p(ev.devices) }
        break
      }
      case 'formats': {
        const p = this.pendingCalls.get('formats')
        if (p) { this.pendingCalls.delete('formats'); p(ev) }
        break
      }
      default: break
    }
  }

  sendCmd(obj) {
    if (this.proc) this.proc.stdin.write(frame(F_CMD, JSON.stringify(obj)))
  }

  sendAudio(chunk) {
    if (!this.proc) return false
    // 帧对齐缓冲：ffmpeg 的 stdout 块不保证是 blockalign 整数倍（s24le=6B/帧，32768%6≠0），
    // 余数留到下一块拼整。DoP 打包器输出天然对齐，这里统一兜底。
    const ba = this.stream?.blockalign || 1
    let buf = chunk
    if (this.remainder?.length) {
      buf = Buffer.concat([this.remainder, chunk])
    }
    const aligned = buf.length - (buf.length % ba)
    this.remainder = aligned < buf.length ? buf.subarray(aligned) : null
    if (aligned <= 0) return true
    this.sentAudioBytes += aligned
    return this.proc.stdin.write(frame(F_PCM, buf.subarray(0, aligned)))
  }

  async listDevices() {
    await this.ensure()
    const devices = await new Promise((resolve) => {
      this.pendingCalls.set('list', resolve)
      this.sendCmd({ cmd: 'list' })
      setTimeout(() => {
        if (this.pendingCalls.has('list')) {
          this.pendingCalls.delete('list')
          resolve([])
        }
      }, 5000)
    })
    return devices
  }

  async listFormats(deviceId) {
    await this.ensure()
    const ev = await new Promise((resolve) => {
      this.pendingCalls.set('formats', resolve)
      this.sendCmd({ cmd: 'list-formats', deviceId: deviceId || null })
      setTimeout(() => {
        if (this.pendingCalls.has('formats')) {
          this.pendingCalls.delete('formats')
          resolve({ formats: [] })
        }
      }, 8000)
    })
    return ev
  }

  // ---------------- 解码泵 ----------------
  killPumps() {
    if (this.pump) {
      try { this.pump.kill() } catch {}
      this.pump = null
    }
    if (this.chainSlot) {
      try { this.chainSlot.pump?.kill?.() } catch {}
      this.chainSlot = null
    }
    this.remainder = null // 换泵余数作废，别把上一首的尾巴拼进新流
  }

  /** ffmpeg 泵：stdout chunk → 侧车；写满（write 返回 false）时压住 ffmpeg，drain 后放行 */
  startPcmPump(path, seekSec, container) {
    const args = buildExclusiveArgs(path, container, { seekSec })
    const proc = spawn(this.ffmpegPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stderrTail = ''
    proc.stderr.on('data', (d) => { stderrTail = (stderrTail + d.toString()).slice(-800) })
    const pump = {
      kind: 'ffmpeg',
      proc,
      kill: () => { try { proc.kill() } catch {} }
    }
    this.pump = pump
    proc.stdout.on('data', (chunk) => {
      // 槽已失效直接丢（切歌/seek 竞态）
      if (this.pump !== pump) return
      const ok = this.sendAudio(chunk)
      if (!ok && proc.stdout.isPaused?.() === false) {
        proc.stdout.pause()
      }
    })
    proc.on('close', (code) => this.onPumpEnd(pump, code || 0, stderrTail))
    proc.on('error', (err) => this.onPumpEnd(pump, -1, String(err.message || err)))
    return pump
  }

  /** DSF→DoP 泵：直读字节流 + 打包成协商容器（32bit）s32le 帧 */
  startDopPump(path, seekSec, info, container) {
    const packer = new DoPPacker({ channels: info.channels === 1 ? 1 : 2, container: container || 32 })
    // 接缝续流时相位必须连续：沿用上一泵的标记奇偶（帧数奇偶即数据流相位）
    if (this.packer) packer.frameIdx = this.packer.frameIdx
    this.packer = packer
    let killed = false
    let innerKill = () => {}
    const pump = {
      kind: 'dsf',
      proc: null,
      kill: () => { killed = true; innerKill() }
    }
    this.pump = pump
    const h = startDsfBytePump(path, info, seekSec, async (interBytes) => {
      if (killed || this.pump !== pump) return
      const out = packer.pack(interBytes)
      if (!out.length) return
      const ok = this.sendAudio(out)
      if (!ok && this.proc) await once(this.proc.stdin, 'drain')
    }, (endInfo) => {
      if (killed || this.pump !== pump) return
      this.onPumpEnd(pump, endInfo.code || 0, endInfo.stderr || '')
    })
    innerKill = h.kill
    return pump
  }

  onPumpEnd(pump, code, stderr) {
    if (this.pump !== pump) return
    this.pump = null
    this.log(`engineC: 泵结束 ${String(this.currentPath).split(/[\\/]/).pop()} code=${code}${stderr ? ' ' + stderr.slice(0, 120) : ''}`)
    if (code !== 0) {
      // 解码失败：关流（设备释放）+ 通知渲染层异常结束
      this.killPumps()
      this.sendCmd({ cmd: 'close' })
      if (this.stream && !this.endedSent) {
        this.endedSent = true
        this.notify('player:c-ended', { code, stderr })
      }
      return
    }
    // 接缝：预攒槽就绪且格式与当前流一致 → 续流；否则 eof → drained 推进
    const slot = this.chainSlot
    if (slot && !slot.ended && this.stream && this.fmtMatches(slot.fmt, this.stream)) {
      this.chainSlot = null
      this.pump = slot.pump
      this.currentPath = slot.path
      this.currentDsf = slot.dsfInfo || null
      this.packer = slot.packer || this.packer
      slot.streaming = true
      slot.pump?.proc?.stdout?.resume?.() // 预攒满了被压住的话，接缝先放行
      for (const c of slot.chunks) this.sendAudio(c)
      slot.chunks = []
      slot.bytes = 0
      const pendingFrames = Math.max(0, Math.round(this.sentAudioBytes / this.stream.blockalign) - this.lastRenderedFrames)
      const delayMs = Math.min(15000, Math.round((pendingFrames / this.stream.rate) * 1000))
      this.baseSec = pendingFrames / this.stream.rate
      this.log(`engineC: 接缝 ${String(slot.path).split(/[\\/]/).pop()}（元数据延后 ${delayMs}ms）`)
      setTimeout(() => this.notify('player:gapless', { path: slot.path }), Math.max(0, delayMs))
      if (slot.ended) this.notify('player:c-ended', { code: 0 })
    } else {
      this.sendCmd({ cmd: 'eof' })
    }
  }

  fmtMatches(fmt, stream) {
    return fmt.rate === stream.rate && fmt.bits === stream.bits && fmt.channels === stream.channels && !!fmt.dop === !!stream.dop
  }

  // ---------------- 公开操作（index.ts 接 IPC） ----------------
  /** 探测源参数（DB 缺字段时兜底；music-metadata 头级解析，毫秒级） */
  async probeSource(path) {
    try {
      const meta = await parseFile(path, { duration: false })
      return {
        rate: meta.format.sampleRate || null,
        bits: meta.format.bitsPerSample || null,
        channels: meta.format.numberOfChannels || null,
        lossless: !!meta.format.lossless
      }
    } catch {
      return { rate: null, bits: null, channels: null, lossless: false }
    }
  }

  /**
   * 引擎C 播放入口。失败一律 {ok:false, reason}，由渲染层回退引擎A/B。
   * dop=true 且源是 DSF → DoP；DFF 不支持 DoP（回退），PCM 走整数直通。
   */
  async decodeC(payload) {
    const { path, format, seekSec = 0, rate, bits, channels, dop, deviceId, volume = 1 } = payload || {}
    await this.ensure()
    this.killPumps()
    this.currentPath = path
    this.currentDsf = null
    this.packer = null

    let spec
    let dsfInfo = null
    let multiplier = null
    if (dop && isDsd(format)) {
      const ext = (format || '').toLowerCase()
      if (ext !== 'dsf') return { ok: false, reason: 'dop-dff-unsupported' }
      dsfInfo = parseDsf(path)
      if (!dsfInfo) return { ok: false, reason: 'dsf-parse-failed' }
      if (dsfInfo.channels > 2) return { ok: false, reason: 'dop-channels-unsupported' }
      const carrier = dopCarrier(dsfInfo.rate)
      multiplier = dsdMultiplier(dsfInfo.rate)
      spec = { rate: carrier, bits: 24, channels: 2, dop: true, deviceId: deviceId || null }
    } else {
      let probed = null
      if (!rate || !bits || !channels) probed = await this.probeSource(path)
      const useRate = rate || probed?.rate
      const useBits = decideBits({ lossless: probed ? probed.lossless : true, bits: bits || probed?.bits })
      const useCh = Math.min(8, channels || probed?.channels || 2)
      if (!useRate) return { ok: false, reason: 'no-rate' }
      spec = { rate: useRate, bits: useBits, channels: useCh, dop: false, deviceId: deviceId || null }
    }

    let opened
    try {
      opened = await this.cmdOpen(spec)
    } catch (err) {
      // 独占不可用（格式不支持/设备占用/独占被禁）：结构化失败，渲染层回退引擎A/B
      return { ok: false, reason: err?.message || 'open-failed' }
    }
    // 开泵：DoP 用 DSF 直读；PCM 用 ffmpeg 出协商容量的整数 PCM
    if (spec.dop) {
      this.currentDsf = dsfInfo
      this.startDopPump(path, seekSec, dsfInfo, opened.container)
    } else {
      this.startPcmPump(path, seekSec, opened.container)
    }
    this.baseSec = seekSec
    // 停摆看门狗：设备楔死（事件风暴/不消费）时位置流会停，按活性兜底推进，
    // 渲染层拿到 code=-1 走回退。position 事件每次喂狗，6s 没心跳即触发。
    this.armWatchdog()
    return {
      ok: true,
      rate: opened.rate,
      container: opened.container,
      bits: opened.bits,
      channels: opened.channels,
      dop: spec.dop,
      multiplier,
      bufferFrames: opened.bufferFrames
    }
  }

  /** 位置流活性看门狗：6s 无 position 且未 ended → 判定设备停摆 */
  armWatchdog() {
    this.disarmWatchdog()
    this.watchdog = setTimeout(() => {
      this.watchdog = null
      if (!this.stream || this.endedSent || this.pausedC) return
      this.log('engineC: 看门狗触发 — 位置流停摆（设备楔死？）')
      this.killPumps()
      this.sendCmd({ cmd: 'close' })
      this.stream = null
      this.endedSent = true
      this.notify('player:c-ended', { code: -1, stderr: 'device-stalled-timeout' })
    }, 6000)
  }

  disarmWatchdog() {
    if (this.watchdog) {
      clearTimeout(this.watchdog)
      this.watchdog = null
    }
  }

  cmdOpen(spec) {
    return new Promise((resolve, reject) => {
      this.pendingOpen = { resolve, reject }
      this.sendCmd({ cmd: 'open', ...spec, volume: Math.min(VOL_MAX, Math.max(0, spec.volume ?? 1)) })
      setTimeout(() => {
        if (this.pendingOpen && this.pendingOpen.resolve === resolve) {
          this.pendingOpen = null
          reject(new Error('open-timeout'))
        }
      }, OPEN_TIMEOUT_MS)
    })
  }

  /** 预攒下一首（无缝接缝用）：格式必须与当前流一致才有意义 */
  prerollC(payload) {
    const { path, format, rate, bits, channels, dop } = payload || {}
    if (!this.stream) return { ok: false, reason: 'no-stream' }
    if (this.chainSlot && this.chainSlot.path === path) return { ok: true, reused: true }
    const fmt = { rate, bits, channels, dop: !!dop }
    if (!this.fmtMatches(fmt, this.stream)) return { ok: false, reason: 'format-mismatch' }
    this.chainSlot?.pump?.kill?.()
    this.chainSlot = null
    // 起一个攒块泵（ffmpeg 或 DSF 直读），不写侧车
    let packer = null
    let dsfInfo = null
    let chunks = []
    let bytes = 0
    let ended = false
    let endInfo = null
    let pumpRef = null
    const slot = {
      path, fmt, chunks, bytes, ended, endInfo,
      dsfInfo: null, packer: null,
      pump: null,
      streaming: false
    }
    const pushChunk = (buf) => {
      if (slot.streaming) {
        // 已接缝：直接续流
        this.sendAudio(buf)
        return
      }
      chunks.push(buf)
      bytes += buf.length
      if (bytes >= PREROLL_MAX_BYTES && slot.pump?.proc?.stdout?.pause) slot.pump.proc.stdout.pause()
    }
    if (dop && isDsd(format) && (format || '').toLowerCase() === 'dsf') {
      dsfInfo = parseDsf(path)
      if (!dsfInfo) return { ok: false, reason: 'dsf-parse-failed' }
      packer = new DoPPacker({ channels: dsfInfo.channels === 1 ? 1 : 2, container: this.stream.container })
      const pump = { kind: 'dsf', proc: null, kill: () => {} }
      let killed = false
      const h = startDsfBytePump(path, dsfInfo, 0, async (interBytes) => {
        if (killed) return
        const out = packer.pack(interBytes)
        if (out.length) pushChunk(out)
      }, (info) => {
        slot.ended = true
        slot.endInfo = info
      })
      pump.kill = () => { killed = true; h.kill() }
      pumpRef = pump
      slot.packer = packer
      slot.dsfInfo = dsfInfo
    } else {
      const proc = spawn(this.ffmpegPath, buildExclusiveArgs(path, this.stream.container), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      const pump = { kind: 'ffmpeg', proc, kill: () => { try { proc.kill() } catch {} } }
      proc.stdout.on('data', (chunk) => {
        if (this.chainSlot !== slot) return
        pushChunk(chunk)
      })
      proc.on('close', (code) => {
        if (this.chainSlot !== slot) return
        slot.ended = true
        slot.endInfo = { code: code || 0 }
      })
      pumpRef = pump
    }
    slot.pump = pumpRef
    this.chainSlot = slot
    return { ok: true }
  }

  pause() {
    if (this.stream) {
      this.pausedC = true
      this.disarmWatchdog() // 暂停时位置流自然停，别让看门狗误杀
      this.sendCmd({ cmd: 'pause' })
    }
  }
  resume() {
    if (this.stream) {
      this.pausedC = false
      this.armWatchdog()
      this.sendCmd({ cmd: 'resume' })
    }
  }
  setVolume(v) {
    if (this.stream && !this.stream.dop) this.sendCmd({ cmd: 'volume', v: Math.min(VOL_MAX, Math.max(0, v)) })
  }

  /** seek：清侧车缓冲（设备缓冲也 reset）+ 重启泵 */
  seek(sec) {
    if (!this.stream) return
    this.baseSec = sec
    this.endedSent = false // seek 回头：结束信号作废，位置通知恢复
    this.armWatchdog()
    this.sendCmd({ cmd: 'flush' })
    this.killPumps()
    if (this.stream.dop && this.currentDsf) {
      this.startDopPump(this.currentPath, sec, this.currentDsf, this.stream.container)
    } else if (this.currentPath) {
      this.startPcmPump(this.currentPath, sec, this.stream.container)
    }
  }

  /** 完全停止：杀泵 + 关流（设备释放） */
  stop() {
    this.disarmWatchdog()
    this.pausedC = false
    this.killPumps()
    if (this.proc) this.sendCmd({ cmd: 'close' })
    this.stream = null
    this.currentPath = ''
    this.currentDsf = null
    this.packer = null
    this.endedSent = false
  }

  shutdown() {
    this.disarmWatchdog()
    this.pausedC = false
    this.killPumps()
    if (this.proc) {
      try { this.proc.kill() } catch {}
      this.proc = null
    }
    this.stream = null
  }
}
