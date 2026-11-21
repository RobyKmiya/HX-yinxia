// 音匣 · 播放状态（队列/模式/统计/无缝衔接编排）
import { defineStore } from 'pinia'
import type { PlayMode, TrackRow } from './types'
import { engine, engineForFormat, isDsdFormat } from '../audio/engine'

function affinity(t: TrackRow): number {
  const now = Date.now()
  const rating = ((t.rating || 0) / 10) * 0.4
  const fav = (t.favorite ? 1 : 0) * 0.2
  const plays = (Math.min(t.playCount || 0, 50) / 50) * 0.2
  let rec = 0
  if (t.lastPlayedAt) {
    const days = (now - Date.parse(t.lastPlayedAt)) / 86400000
    rec = Math.max(0, 1 - days / 30) * 0.2
  }
  return rating + fav + plays + rec + 0.05 // 底权，避免 0 权曲目永不命中
}

function weightedPick(rows: TrackRow[], excludeIdx: number): number {
  const weights = rows.map((r, i) => (i === excludeIdx ? 0 : affinity(r)))
  const total = weights.reduce((a, b) => a + b, 0)
  if (total <= 0) return rows.length ? (excludeIdx + 1) % rows.length : -1
  let x = Math.random() * total
  for (let i = 0; i < rows.length; i++) {
    x -= weights[i]
    if (x <= 0) return i
  }
  return rows.length - 1
}

export const MODE_LABELS: Record<PlayMode, string> = {
  order: '顺序',
  list: '列表循环',
  one: '单曲循环',
  random: '随机',
  smart: '最懂我'
}

// tick 现在是 60fps，但没说要把 IPC 也抬到 60Hz——
// 歌词/迷你窗 10Hz 足够（人眼看歌词不要 16ms 精度），顺带省掉 6 倍 IPC。
let lastIpcAt = 0
let lastGaplessAt = 0

export const usePlayerStore = defineStore('player', {
  state: () => ({
    queue: [] as TrackRow[],
    index: -1,
    current: null as TrackRow | null,
    playing: false,
    position: 0,
    duration: 0,
    engine: 'A' as 'A' | 'B' | 'C',
    cInfo: null as { rate: number; container: number; bits: number; channels: number; dop: boolean; multiplier: number | null } | null,
    mode: 'list' as PlayMode,
    volume: 0.9,
    /** 引擎B 跳转要重启解码泵，期间声音还没到（UI 据此显示「跳转中」） */
    seeking: false,
    queueOpen: false,
    playStartedAt: 0,
    swappedThisTrack: false,
    preloadedFor: -1,
    prerolledFor: -1
  }),
  actions: {
    init() {
      engine.onTick = (pos, dur) => {
        this.position = pos
        if (dur) this.duration = dur
        const now = performance.now()
        // IPC（桌面歌词 + 迷你窗）压到 10Hz
        if (now - lastIpcAt >= 100) {
          lastIpcAt = now
          if (this.current) this.pushStatus(this.current, pos)
        }
        // 无缝衔接检查 10Hz 足够（预载提前 5~6 秒）
        if (now - lastGaplessAt >= 100) {
          lastGaplessAt = now
          this.tryGapless()
        }
      }
      engine.onSeekState = (s) => {
        this.seeking = s
      }
      engine.onEnded = (completed) => {
        void this.onTrackFinished(completed)
      }
      engine.onEngineChange = (m) => {
        this.engine = m
        if (m !== 'C') this.cInfo = null
      }
      engine.onCInfo = (info) => {
        this.cInfo = info
      }
      void window.yinxia.getSettings().then((s) => {
        engine.setOutput(s?.output)
        this.applyAudioSettings()
      })
      // 引擎B 无缝接缝：音频已经在播下一首了，这里只更新元数据，绝不碰 worklet
      engine.onGapless = (path) => {
        const qi = this.queue.findIndex((x) => x.path === path)
        if (qi < 0) return
        const next = this.queue[qi]
        if (this.current) {
          void window.yinxia.playEnd(this.current.id, Math.round(this.duration * 1000), true)
        }
        this.index = qi
        this.current = next
        this.duration = next.duration || 0
        engine.duration = this.duration
        this.position = 0
        this.playStartedAt = Date.now()
        this.prerolledFor = -1
        this.swappedThisTrack = true
        void window.yinxia.playStart(next.id)
        this.updateMediaSession(next)
        window.yinxia.sendLyricTrack({ trackId: next.id, title: next.title, artist: next.artist || '' })
      }
      engine.setVolume(this.volume)
      window.yinxia.onTrayAction((a) => {
        if (a === 'toggle') void this.toggle()
        else if (a === 'next') void this.next()
        else if (a === 'prev') this.prev()
      })
      // 系统媒体控制（SMTC）
      if ('mediaSession' in navigator) {
        navigator.mediaSession.setActionHandler('play', () => void this.toggle())
        navigator.mediaSession.setActionHandler('pause', () => void this.toggle())
        navigator.mediaSession.setActionHandler('previoustrack', () => this.prev())
        navigator.mediaSession.setActionHandler('nexttrack', () => void this.next())
      }
    },

    /** 把播放态推给桌面歌词/迷你窗（10Hz 节流后调用） */
    /** 应用 EQ / ReplayGain（启动 + 设置变更 + 切曲时调用） */
    applyAudioSettings() {
      const s = (window as any).__yinxiaSettings
      if (!s) return
      engine.setOutput(s.output) // 引擎C 配置（engine/device/dop/softVolume）
      engine.setEQ(s.eq?.enabled ? s.eq.bands : new Array(10).fill(0))
      const rg = s.replayGain || {}
      const cur = this.current
      engine.setReplayGain(!!rg.enabled, cur?.replayGain ?? 0, rg.preampDb || 0)
    },
    pushStatus(t: TrackRow, pos: number) {
      window.yinxia.sendLyricSync({ trackId: t.id, timeMs: Math.round(pos * 1000), playing: this.playing })
      window.yinxia.sendMiniState({
        trackId: t.id,
        title: t.title,
        artist: t.artist || '',
        cover: t.cover || '',
        position: pos,
        duration: this.duration,
        playing: this.playing,
        favorite: !!t.favorite
      })
    },

    playTracks(tracks: TrackRow[], startIdx: number) {
      this.queue = tracks
      this.index = startIdx
      void this.startCurrent(0)
    },

    async startCurrent(seekSec = 0) {
      const t = this.queue[this.index]
      if (!t) return
      // 记上一曲的收听统计
      if (this.current && this.playStartedAt) {
        void window.yinxia.playEnd(this.current.id, Math.round(this.position * 1000), false)
      }
      this.current = t
      this.duration = t.duration || 0
      this.position = seekSec
      this.swappedThisTrack = false
      this.preloadedFor = -1
      this.prerolledFor = -1
      if (!t.duration) {
        // 无时长（DSD/TTA 等兜底入库）：播放前用 ffmpeg 补测，并回写数据库
        const d = await window.yinxia.probeDuration(t.path).catch(() => null)
        if (d) {
          this.duration = d
          engine.duration = d
          t.duration = d
          const qi = this.queue.findIndex((x) => x.id === t.id)
          if (qi >= 0) this.queue[qi] = { ...this.queue[qi], duration: d }
          void window.yinxia.setDuration(t.id, d).catch(() => false)
        }
      }
      try {
        await engine.play(t, seekSec)
        this.playing = true
        this.playStartedAt = Date.now()
        window.yinxia.sendLyricTrack({ trackId: t.id, title: t.title, artist: t.artist || '' })
        void window.yinxia.playStart(t.id).then((row) => {
          if (row && this.current && row.id === this.current.id) {
            this.current = row // 拿回最新 playCount
            const qi = this.queue.findIndex((x) => x.id === row.id)
            if (qi >= 0) this.queue[qi] = row
          }
        })
        this.updateMediaSession(t)
      } catch (err) {
        console.error('播放失败', t.title, err)
        this.playing = false
      }
    },

    async onTrackFinished(completed: boolean) {
      const t = this.current
      if (t) {
        void window.yinxia.playEnd(t.id, Math.round(this.duration * 1000), completed)
      }
      if (this.mode === 'one' && completed) {
        await this.startCurrent(0)
        return
      }
      await this.advance(1, completed)
    },

    async advance(dir: 1 | -1, _auto = true) {
      const n = this.queue.length
      if (!n) return
      if (this.mode === 'order' && this.index + dir >= n) {
        this.playing = false
        this.position = 0
        return // 顺序模式播完即停
      }
      let next: number
      if (this.mode === 'random') {
        next = n > 1 ? weightedPick(this.queue, this.index) : 0
      } else if (this.mode === 'smart') {
        next = n > 1 ? weightedPick(this.queue, this.index) : 0
      } else {
        next = (this.index + dir + n) % n
      }
      this.index = next
      await this.startCurrent(0)
    },

    next() {
      return this.advance(1)
    },
    prev() {
      if (this.position > 3) {
        engine.seek(0)
        return
      }
      return this.advance(-1)
    },

    async toggle() {
      if (!this.current) {
        if (this.queue.length) await this.startCurrent(0)
        return
      }
      if (this.playing) {
        engine.pause()
        this.playing = false
      } else {
        await engine.resume()
        this.playing = true
      }
    },

    /** 引擎C 当前是否在 DoP 模式（预攒判断用） */
    cDop(): boolean {
      return !!this.cInfo?.dop
    },
    /** 引擎C 无缝衔接的格式一致性：同率/同声道；DoP 时下一首也须是 DSF */
    cSameFormat(next: TrackRow): boolean {
      if (!this.cInfo) return false
      if (this.cInfo.dop) return isDsdFormat(next.format)
      return (next.sampleRate || 0) === this.cInfo.rate && (next.channels ?? 2) === this.cInfo.channels
    },

    seekTo(sec: number) {
      this.position = sec
      this.prerolledFor = -1 // seek 会重启解码泵，旧预解码作废
      engine.seek(sec)
    },

    setVolume(v: number) {
      this.volume = v
      engine.setVolume(v)
    },

    jumpTo(i: number) {
      if (i < 0 || i >= this.queue.length) return
      this.index = i
      void this.startCurrent(0)
    },

    updateMediaSession(t: TrackRow) {
      if (!('mediaSession' in navigator)) return
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: t.title || '',
          artist: t.artist || '',
          album: t.album || ''
        })
        navigator.mediaSession.playbackState = this.playing ? 'playing' : 'paused'
      } catch {}
    },

    /** 无缝衔接：引擎A 预载+换元素；引擎B 预解码+主进程接缝 */
    tryGapless() {
      if (!this.duration || !this.playing) return
      const n = this.queue.length
      const remaining = this.duration - this.position

      // 引擎C：同格式（同率/同位深/同声道 或同为 DoP）提前预攒，接缝由主进程续流完成
      if (this.engine === 'C') {
        if (remaining > 6 || remaining <= 0.15) return
        if (this.mode === 'random' || this.mode === 'smart') return
        if (!this.cInfo) return
        const nextIdx = this.mode === 'one' ? this.index : (this.index + 1) % n
        const next = this.queue[nextIdx]
        if (!next || !this.cSameFormat(next)) return
        if (this.prerolledFor === next.id) return
        this.prerolledFor = next.id
        void window.yinxia.prerollC({
          path: next.path,
          format: next.format,
          rate: this.cInfo.rate,
          bits: this.cInfo.bits,
          channels: this.cInfo.channels,
          dop: this.cDop()
        })
        return
      }

      // 引擎B：提前 6 秒让主进程把下一首解出来攒着，接缝由主进程在解码结束时完成
      if (this.engine === 'B') {
        if (remaining > 6 || remaining <= 0.15) return
        if (this.mode === 'random' || this.mode === 'smart') return // 目标不确定，不预解码
        if (n < 1) return
        const nextIdx = this.mode === 'one' ? this.index : (this.index + 1) % n
        const next = this.queue[nextIdx]
        if (!next || engineForFormat(next.format) !== 'B') return
        if (this.prerolledFor === next.id) return
        this.prerolledFor = next.id
        void window.yinxia.preroll({ path: next.path, sampleRate: engine.sampleRate })
        return
      }

      if (this.engine !== 'A') return
      if (this.mode === 'one') return
      if (n < 2 || remaining > 5) return
      const nextIdx =
        this.mode === 'random' || this.mode === 'smart'
          ? -1 // 随机/智能模式不预载（目标不确定），自然结束走 advance
          : (this.index + 1) % n
      if (nextIdx < 0) return
      const next = this.queue[nextIdx]
      if (engineForFormat(next.format) !== 'A') return
      if (remaining > 0.6) {
        if (this.preloadedFor !== next.id) {
          engine.preloadNext(next)
          this.preloadedFor = next.id
        }
      } else if (!this.swappedThisTrack) {
        this.swappedThisTrack = true
        void window.yinxia.playEnd(this.current!.id, Math.round(this.duration * 1000), true)
        engine.swapToPreloaded(next).then(() => {
          this.index = nextIdx
          this.current = next
          this.duration = next.duration || 0
          this.playStartedAt = Date.now()
          void window.yinxia.playStart(next.id)
          this.updateMediaSession(next)
        })
      }
    }
  }
})
