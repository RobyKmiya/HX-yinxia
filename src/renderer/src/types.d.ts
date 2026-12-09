// 音匣 · 桥接类型（渲染层）
export interface TrackRow {
  id: number
  path: string
  title: string
  artist: string | null
  album: string | null
  format: string
  duration: number | null
  rating: number
  favorite: number
  playCount: number
  lastPlayedAt: string | null
  sampleRate: number | null
  bitDepth: number | null
  channels?: number | null
  cover: string | null
  coverSource?: string | null
  coverManual?: number
  addedAt: string
  missing: number
}

export interface CoverCandidate {
  source: string
  sourceId?: string
  title: string
  artist: string
  album: string
  coverUrl: string
  thumbUrl?: string
  score: number
}

export interface FolderRoot {
  path: string
  name: string
  parent?: string
  exists: boolean
  trackCount: number
  missingCount: number
  noCoverCount: number
  bytes: number
}

export interface FolderGroup {
  name: string
  path: string
  count: number
  cover: string
}

export interface ScanProgress {
  total: number
  done: number
  file: string
}

export interface ScanReport {
  scanned: number
  added: number
  updated: number
  failed: number
  errors: string[]
  missing: number
  busy?: boolean
}

export type PlayMode = 'order' | 'list' | 'one' | 'random' | 'smart'

export interface YinxiaBridge {
  appInfo: () => Promise<{ version: string; dataDir: string; electron: string; node: string; ffmpeg: boolean }>
  getSettings: () => Promise<Record<string, any>>
  saveSettings: (patch: Record<string, any>) => Promise<Record<string, any>>
  pickFolder: () => Promise<string | null>
  addFolder: (folder: string) => Promise<ScanReport | { error: string }>
  rescan: () => Promise<ScanReport>
  listTracks: (query: {
    search?: string
    sort?: string
    limit?: number
    offset?: number
    favoriteOnly?: boolean
    minRating?: number
  }) => Promise<{ rows: TrackRow[]; total: number }>
  rateTrack: (id: number, rating: number) => Promise<TrackRow>
  favTrack: (id: number, fav: boolean) => Promise<TrackRow>
  getTrack: (id: number) => Promise<TrackRow | undefined>
  setDuration: (id: number, dur: number) => Promise<boolean>
  playStart: (id: number) => Promise<TrackRow | undefined>
  probeDuration: (path: string) => Promise<number | null>
  preroll: (payload: { path: string; sampleRate: number }) => Promise<{ ok: boolean; reason?: string; reused?: boolean }>
  ack: (frames: number) => void
  onGapless: (cb: (p: { path: string }) => void) => void

  // M2 视图 / 歌单 / 批量
  listViews: () => Promise<{ id: number; name: string; sort: any; filter: any }[]>
  saveView: (v: { name: string; sort: any; filter: any }) => Promise<any>
  deleteView: (name: string) => Promise<any>
  listPlaylists: () => Promise<{ id: number; name: string; kind: 'manual' | 'smart'; count: number; rules: any }[]>
  createPlaylist: (name: string, kind?: 'manual' | 'smart', rules?: any) => Promise<any>
  renamePlaylist: (id: number, name: string) => Promise<any>
  deletePlaylist: (id: number) => Promise<any>
  playlistTracks: (id: number) => Promise<TrackRow[]>
  addToPlaylist: (id: number, ids: number[]) => Promise<boolean>
  removeFromPlaylist: (id: number, ids: number[]) => Promise<boolean>
  moveInPlaylist: (id: number, trackId: number, dir: 1 | -1) => Promise<boolean>
  setSmartRules: (id: number, rules: any) => Promise<any>
  batchFav: (ids: number[], fav: boolean) => Promise<number>
  batchRate: (ids: number[], rating: number) => Promise<number>
  batchRemove: (ids: number[], opts?: { deleteFiles?: boolean }) => Promise<{ removed: number; filesDeleted: number; errors: string[] }>
  statsSummary: () => Promise<{ tracks: number; favorites: number; rated: number; plays: number }>
  exportM3U: (playlistId: number) => Promise<{ path: string; written: number } | null>
  exportM3UCopy: (playlistId: number) => Promise<{ dir: string; written: number; copied: number; errors: string[] } | null>
  importM3U: (playlistId: number) => Promise<{ path: string; matched: number; missingPaths: string[] } | null>
  playEnd: (id: number, playedMs: number, completed: boolean) => Promise<TrackRow | undefined>
  decode: (payload: { path: string; format: string; sampleRate: number; seekSec?: number; force?: boolean }) => Promise<{ ok: boolean; engine?: string; reason?: string }>
  stopDecode: () => void
  onPcm: (cb: (chunk: Uint8Array) => void) => void
  onDecodeEnd: (cb: (info: { code: number; stderr: string }) => void) => void
  // M6 顺序4：引擎C WASAPI 独占
  decodeC: (payload: {
    path: string
    format: string
    seekSec?: number
    rate?: number | null
    bits?: number | null
    channels?: number | null
    dop?: boolean
    deviceId?: string | null
    volume?: number
  }) => Promise<{ ok: boolean; reason?: string; rate?: number; container?: number; bits?: number; channels?: number; dop?: boolean; multiplier?: number | null; bufferFrames?: number }>
  prerollC: (payload: { path: string; format: string; rate?: number | null; bits?: number | null; channels?: number | null; dop?: boolean }) => Promise<{ ok: boolean; reason?: string; reused?: boolean }>
  cControl: (payload: { action: 'pause' | 'resume' | 'seek' | 'volume' | 'stop'; value?: number }) => void
  cDevices: () => Promise<{ id: string; name: string; default: boolean; active: boolean }[]>
  cFormats: (deviceId: string | null) => Promise<{ deviceId?: string; name?: string; formats: [number, number, number, number][] }>
  cStatus: () => Promise<{ available: boolean; active: boolean; stream: any }>
  onCPos: (cb: (p: { frames: number; rate: number }) => void) => void
  onCEnded: (cb: (p: { code: number; stderr?: string }) => void) => void
  setTray: (dataUrl: string) => Promise<boolean>
  setThumbar: (icons: { prev: string; playpause: string; next: string }) => Promise<boolean>
  onTrayAction: (cb: (action: string) => void) => void
  // M3 歌词
  lyricGet: (trackId: number) => Promise<{
    kind: 'lrc' | 'word'
    lines: { t: number; d?: number; text: string; words?: { t: number; d: number; w: string }[] }[]
    offset: number
    translation: { t: number; text: string }[]
    source: string
  } | null>
  lyricSetOffset: (trackId: number, deltaMs: number) => Promise<boolean>
  lyricSaveManual: (trackId: number, content: string) => Promise<boolean>
  lyricRescan: () => Promise<{ paired: number; embedded: number; skipped: number }>
  lyricWindowOpen: () => Promise<boolean>
  lyricWindowClose: () => Promise<boolean>
  lyricWindowLock: (locked: boolean) => Promise<boolean>
  lyricStyleSave: (style: Record<string, any>) => Promise<Record<string, any>>
  sendLyricSync: (payload: { trackId: number; timeMs: number; playing: boolean }) => void
  sendLyricTrack: (payload: { trackId: number; title: string; artist: string }) => void
  onLyricSync: (cb: (p: { trackId: number; timeMs: number; playing: boolean }) => void) => void
  onLyricTrack: (cb: (p: { trackId: number; title: string; artist: string }) => void) => void
  onLyricStyle: (cb: (s: Record<string, any>) => void) => void
  onLyricWindowState: (cb: (s: { open: boolean; locked: boolean }) => void) => void
  onLyricPaired: (cb: (r: { paired: number; embedded: number; skipped: number }) => void) => void

  // M6 ReplayGain
  rgScan: (ids: number[] | null) => Promise<{ ok: boolean; reason?: string; total?: number | null }>
  rgCancel: () => Promise<boolean>
  onRgProgress: (cb: (p: { done: number; total: number; file: string }) => void) => void
  onRgDone: (cb: (r: { done: number; failed: number; cancelled: boolean }) => void) => void

  // M6 顺序3 重复检测 / 统计报告
  dupScan: () => Promise<{ gid: number; key: string; keep: number; rows: any[] }[]>
  dupResolve: (keepId: number, removeIds: number[], opts?: { deleteFiles?: boolean; merge?: boolean }) => Promise<{ removed: number; filesDeleted: number; errors: string[] }>
  statsReport: () => Promise<any>

  // M4 Mini 悬浮窗 / 背景
  miniWindowOpen: () => Promise<boolean>
  miniWindowClose: () => Promise<boolean>
  miniSetFolded: (folded: boolean) => Promise<boolean>
  miniDragStart: () => Promise<boolean>
  miniMove: (dx: number, dy: number) => Promise<boolean>
  miniDragEnd: () => Promise<boolean>
  miniMenu: (pos: { x: number; y: number }) => Promise<boolean>
  sendMiniAction: (action: string) => void
  restoreMain: () => void
  sendMiniState: (payload: Record<string, any>) => void
  onMiniState: (cb: (p: Record<string, any>) => void) => void
  onMiniFolded: (cb: (f: boolean) => void) => void
  onMiniAction: (cb: (a: string) => void) => void
  onMiniWindowState: (cb: (s: { open: boolean; folded: boolean }) => void) => void
  bgPickImage: () => Promise<Record<string, any> | null>
  bgSet: (patch: Record<string, any>) => Promise<Record<string, any>>
  onBackgroundChanged: (cb: (b: Record<string, any>) => void) => void
  backgroundSync: (payload: Record<string, any>) => void

  // 0.5.0 文件夹管理 / 封面
  listFolders: () => Promise<FolderRoot[]>
  folderTree: (root: string) => Promise<FolderGroup[]>
  rescanFolder: (root: string) => Promise<ScanReport | { error: string; message?: string }>
  removeFolder: (root: string, opts?: { purgeTracks?: boolean }) => Promise<{ removedTracks: number; folder: string }>
  openFolder: (root: string) => Promise<{ ok?: boolean; error?: string }>
  revealPath: (p: string) => Promise<boolean>
  coverSearch: (track: { title: string; artist?: string | null; album?: string | null }) => Promise<CoverCandidate[] | { error: string; candidates: CoverCandidate[] }>
  coverApply: (payload: { trackId: number; url?: string; coverUrl?: string; source?: string }) => Promise<{ ok?: boolean; row?: TrackRow; error?: string; message?: string }>
  coverUpload: (trackId: number) => Promise<{ ok?: boolean; row?: TrackRow; canceled?: boolean; error?: string; message?: string }>
  coverClear: (trackId: number) => Promise<{ ok: boolean; row: TrackRow }>
  coverAutoOne: (trackId: number) => Promise<{ trackId: number; applied: boolean; cover?: string; candidates: CoverCandidate[]; score?: number }>
  coverBatch: (opts?: { ids?: number[] | null; onlyMissing?: boolean; minScore?: number; limit?: number }) => Promise<{ total: number; done: number; applied: number; skipped: number; failed: number; stopped: boolean }>
  coverCancel: () => Promise<boolean>
  onCoverProgress: (cb: (p: { total: number; done: number; applied: number; skipped: number; current: string }) => void) => void
  onCoverDone: (cb: (r: any) => void) => void

  onScanProgress: (cb: (p: ScanProgress) => void) => void
  onScanDone: (cb: (r: ScanReport) => void) => void
  onLibraryEvent: (cb: (ev: { type: string; file?: string; error?: string }) => void) => void

  // M5 转换中心
  convertFormats: () => Promise<Record<string, ConvertFormat>>
  convertStart: (ids: number[], opts: ConvertOptions) => Promise<{ queued: number; errors: string[] }>
  convertQueue: () => Promise<ConvertJob[]>
  convertCancel: (jobId: number) => Promise<boolean>
  convertPickDir: () => Promise<string | null>
  convertClearFinished: () => Promise<boolean>
  onConvertProgress: (cb: (job: ConvertJob) => void) => void

  // M5.2 波形
  wavePeaks: (payload: { path: string; buckets?: number }) => Promise<{
    ok: boolean
    reason?: string
    cached?: boolean
    peaks?: number[]
    duration?: number
    rate?: number
    buckets?: number
    ms?: number
  }>
  onWaveProgress: (cb: (p: { path: string; progress: number }) => void) => void

  // M5.2 剪辑：试听与导出
  clipPreview: (payload: { path: string; start: number; end: number; rate?: number }) => Promise<{
    ok: boolean
    error?: string
    data?: Uint8Array
    frames?: number
    rate?: number
    duration?: number
    limit?: number
  }>
  clipExport: (payload: {
    path: string
    start: number
    end: number
    format: string
    bitrate?: number | null
    vbr?: boolean
    bitDepth?: number | null
    sampleRate?: number | null
    channels?: number | null
    fadeIn?: number
    fadeOut?: number
    gainDb?: number
    tag?: string
    outDir?: string | null
    autoImport?: boolean
  }) => Promise<{ ok: boolean; error?: string; outPath?: string; size?: number; imported?: number }>
  onClipProgress: (cb: (p: { progress: number }) => void) => void
  clipTimelineExport: (payload: {
    segments: { path: string; title?: string; start: number; end: number }[]
    format: string
    bitrate?: number | null
    vbr?: boolean
    bitDepth?: number | null
    sampleRate?: number | null
    channels?: number | null
    fadeIn?: number
    fadeOut?: number
    gainDb?: number
    tag?: string
    outDir?: string | null
    autoImport?: boolean
  }) => Promise<{ ok: boolean; error?: string; outPath?: string; size?: number; imported?: number; duration?: number; segments?: number }>

  // M5.2 剪辑工程
  clipProjectSave: (payload: {
    id?: number | null
    name: string
    trackPath: string
    trackId?: number | null
    trackTitle?: string
    segments: { path: string; title?: string; start: number; end: number }[]
    opts?: Record<string, any>
  }) => Promise<{ ok: boolean; project?: ClipProject; error?: string }>
  clipProjectList: () => Promise<ClipProject[]>
  clipProjectLoad: (id: number) => Promise<{ ok: boolean; project?: ClipProject; error?: string }>
  clipProjectDelete: (id: number) => Promise<{ ok: boolean }>
  clipProjectExport: (payload: number | { id: number; path?: string }) => Promise<{ ok: boolean; path?: string; error?: string; canceled?: boolean }>
  clipProjectImport: (payload?: { path?: string }) => Promise<{ ok: boolean; project?: ClipProject; missing?: number; error?: string; canceled?: boolean }>
}

export interface ClipProject {
  id: number
  name: string
  trackId: number | null
  trackPath: string
  trackTitle: string
  segments: { path: string; title?: string; start: number; end: number }[]
  segCount: number
  total: number
  opts: Record<string, any>
  createdAt: string
  updatedAt: string
}

export interface ConvertFormat {
  label: string
  ext: string
  codec: string
  lossy: boolean
  cover: boolean
  bitrates: number[]
  defaultBitrate?: number
  vbr: boolean
  bitDepths: number[]
  defaultBitDepth?: number
  sampleRates: number[]
}

export interface ConvertOptions {
  format: string
  bitrate?: number | null
  vbr?: boolean
  sampleRate?: number | null
  bitDepth?: number | null
  channels?: number | null
  outDir?: string | null
  keepOriginal?: boolean
  verify?: boolean
}

export interface ConvertJob {
  id: number
  dbId: number
  trackId: number
  title: string
  input: string
  output: string
  format: string
  opts: ConvertOptions
  status: 'queued' | 'running' | 'done' | 'error' | 'canceled'
  progress: number
  error?: string | null
  duration: number
  size: number
  verified?: boolean
  problems?: string[]
  createdAt?: string
}

declare global {
  interface Window {
    yinxia: YinxiaBridge
  }
}
