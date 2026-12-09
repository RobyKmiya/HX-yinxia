// 音匣 · 主进程入口（M0 曲库 + M1 播放引擎）
import { app, BrowserWindow, ipcMain, dialog, Tray, Menu, nativeImage, screen, shell } from 'electron'
import { join, normalize } from 'node:path'
import { existsSync, readFileSync, appendFileSync, mkdirSync, statSync, renameSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

// 本机（win32 26200）Chromium 沙箱被系统策略强杀：无 --no-sandbox 时浏览器进程
// 以 RESULT_CODE_KILLED_BAD_MESSAGE(3) 退出，实测 --no-sandbox 可用（2026-11-20）。
app.commandLine.appendSwitch('no-sandbox')

// 主进程底底：未捕鎏异常只写日�，不弹政错框、不退出（外接盘掉线时 chokidar 会招 UNKNOWN）。
process.on('uncaughtException', (err) => {
  try {
    appendFileSync(BOOT_LOG, new Date().toISOString() + ' uncaughtException: ' + (err && err.stack ? err.stack : String(err)) + '\n')
  } catch {
    /* ignore */
  }
})
process.on('unhandledRejection', (reason) => {
  try {
    appendFileSync(BOOT_LOG, new Date().toISOString() + ' unhandledRejection: ' + (reason && reason.stack ?reason.stack : String(reason)) + '\n')
  } catch {
    /* ignore */
  }
})

// 数据目录（0.6.0）：打包态放 %APPDATA%\音匣\data，首次启动从安装目录旁的 data 迁移一次，
// 覆盖安装不再影响曲库；迁移失败则回退旧目录，保证应用仍能启动。
const DATA_INFO = resolveDataDir({
  packaged: app.isPackaged,
  exeDir: app.isPackaged ? join(app.getPath('exe'), '..') : app.getAppPath(),
  appPath: app.getAppPath(),
  userDataDir: app.getPath('userData')
})
const DATA_DIR = DATA_INFO.dir
const COVERS_DIR = join(DATA_DIR, 'covers')
const PEAKS_DIR = join(DATA_DIR, 'peaks') // 波形峰值缓存（DSD 一首首次要 2~11 秒，必须缓存）
const peaksMem = new Map<string, any>()

// 调试端口支持文件触发（data/cdp-port），便于从资源管理器等无法传参的环境启动验收
try {
  const portFile = join(DATA_DIR, 'cdp-port')
  if (existsSync(portFile)) {
    const port = readFileSync(portFile, 'utf8').trim()
    if (port && /^\d+$/.test(port)) app.commandLine.appendSwitch('remote-debugging-port', port)
  }
} catch {
  /* 调试端口可选 */
}

import { openDb } from './core/db.mjs'
import { loadSettings, saveSettings } from './core/settings.mjs'
import { scanFolders } from './core/scanner.mjs'
import { queryTracks, SORT_KEYS } from './core/query.mjs'
import { startWatcher, stopWatcher } from './core/watcher.mjs'
import { classifyRoots } from './core/paths.mjs'
import { resolveDataDir } from './core/datadir.mjs'

// 只把「真实可用」的目录交给扫描/监听，失效目录标记后跳过，绝不交给 fs/chokidar 去 lstat。
function liveFolders(): string[] {
  const list = Array.isArray((settings as any)?.folders) ? (settings as any).folders : []
  const { valid, invalid } = classifyRoots(list)
  if (invalid.length) {
    ;(settings as any).invalidFolders = invalid.map((i) => ({ ...i, at: new Date().toISOString() }))
    try {
      saveSettings(DATA_DIR, settings)
    } catch {
      /* 落盘失败不影响启动 */
    }
    try {
      appendFileSync(
        BOOT_LOG,
        new Date().toISOString() +
          ' roots: 跳过 ' +
          invalid.length +
          ' 个失效目录 — ' +
          invalid.map((i) => i.path + '(' + i.reason + ')').join(', ') +
          '\n'
      )
    } catch {
      /* ignore */
    }
  } else if ((settings as any).invalidFolders) {
    delete (settings as any).invalidFolders
  }
  return valid
}

import { startDecodePump, needsEngineB, buildDecodeArgs, probeDuration } from './core/media.mjs'
import { recordPlayStart, recordPlayEnd, setRating, setFavorite, getTrack } from './core/stats.mjs'
import { listViews, saveView, deleteView } from './core/views.mjs'
import {
  listPlaylists, createPlaylist, renamePlaylist, deletePlaylist,
  playlistTracks, addToPlaylist, removeFromPlaylist, moveInPlaylist, setSmartRules
} from './core/playlists.mjs'
import { batchFavorite, batchRating, removeTracks, statsSummary } from './core/batch.mjs'
import { exportM3U, exportM3UCopy, importM3U } from './core/m3u.mjs'
import { autoPairLyrics, parseLyricText } from './core/lyrics.mjs'
import { backupOnce } from './core/backup.mjs'
import { scanReplayGain } from './core/rg.mjs'
import { scanDuplicates, resolveDuplicates } from './core/dups.mjs'
import { aggregateReport } from './core/stats-report.mjs'
import { FORMATS, formatOf, convertOne, outputPathFor, verifyLossless, fileSize } from './core/convert.mjs'
import { computePeaks } from './core/waveform.mjs'
import { decodeRange, exportClip, clipOutputPath, PREVIEW_LIMIT_SEC } from './core/clip.mjs'
import { exportTimeline } from './core/timeline-export.mjs'
import { saveProject, listProjects, loadProject, deleteProject, buildProjectFile, parseProjectFile, PROJECT_EXT } from './core/projects.mjs'
import { EngineC } from './core/engineC.mjs'
import { listFolderRoots, folderTree, rescanRoot, removeFolderRoot } from './core/folders.mjs'
import { searchOnline, downloadCover, applyCoverPath, clearCover, importLocalCover, autoCoverForTrack, batchAutoCover } from './core/covers.mjs'
import { parseFile as parseAudioMeta } from 'music-metadata'

// 启动取证日志（无论从 shell/资源管理器/快捷方式启动都可查）
// 轮转：超过 2MB 就把当前档挤成 main-boot.log.1（只留一份旧档），
// 保证最近现场永远在 main-boot.log 里，且日志不会无限膨胀。
const BOOT_LOG = join(DATA_DIR, 'main-boot.log')
const BOOT_LOG_MAX = 2 * 1024 * 1024
let bootLogBytes = -1
function bootLog(msg) {
  try {
    mkdirSync(DATA_DIR, { recursive: true })
    if (bootLogBytes < 0) bootLogBytes = existsSync(BOOT_LOG) ? statSync(BOOT_LOG).size : 0
    if (bootLogBytes > BOOT_LOG_MAX) {
      try {
        renameSync(BOOT_LOG, `${BOOT_LOG}.1`)
        bootLogBytes = 0
      } catch {
        /* 轮转失败不阻断写日志，下次再试 */
      }
    }
    const line = `${new Date().toISOString()} ${msg}\n`
    appendFileSync(BOOT_LOG, line)
    bootLogBytes += Buffer.byteLength(line)
  } catch {}
}

/** ffmpeg-static 路径（打包态在 app.asar.unpacked；可选依赖，缺失返回 null） */
function ffmpegPath() {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const p = require('ffmpeg-static')
    if (!p) return null
    return app.isPackaged ? p.replace('app.asar', 'app.asar.unpacked') : p
  } catch {
    return null
  }
}

let win = null
let lyricWin = null
let miniWin = null
let db = null
let settings = null
let scanning = false
let tray = null
let decodeToken = 0 // 防止旧泵消息串扰
let liveFeed: FeedSlot | null = null // 正在推流给渲染层的解码槽
let preFeed: FeedSlot | null = null // 预解码好的下一首（等接缝）
let miniDragStart = null // mini 手动拖动起点 {x,y}
const miniSnapEnabled = true
let rgScanCancel = false // ReplayGain 批量扫描取消标志
let coverBatchCancel = false // 0.5.0 批量补封面取消标志

// 引擎C：WASAPI 独占输出（M6 顺序4）。侧车 exe 打包态在 resources/bin，开发态在 native/.../target/release
function sidecarPath(): string | null {
  const devPath = join(app.getAppPath(), 'native', 'yinxia-wasapi', 'target', 'release', 'yinxia-wasapi.exe')
  const packedPath = join(process.resourcesPath || '', 'bin', 'yinxia-wasapi.exe')
  const p = app.isPackaged ? packedPath : devPath
  return existsSync(p) ? p : null
}
const engineC = new EngineC({
  ffmpegPath: ffmpegPath() || '',
  sidecarPath: sidecarPath(),
  log: (m) => bootLog(m),
  notify: (ch, payload) => send(ch, payload)
})

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

// ---- 桌面歌词窗（M3）----
function createLyricWindow() {
  if (lyricWin && !lyricWin.isDestroyed()) {
    lyricWin.show()
    return
  }
  const st = settings.lyricWin || { locked: true, width: 900, height: 150 }
  lyricWin = new BrowserWindow({
    width: st.width || 900,
    height: st.height || 150,
    x: st.x, y: st.y,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), backgroundThrottling: false }
  })
  lyricWin.setAlwaysOnTop(true, 'screen-saver')
  lyricWin.setVisibleOnAllWorkspaces(true)
  lyricWin.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'lyric-window' })
  lyricWin.once('ready-to-show', () => {
    lyricWin.show()
    applyLyricLock(st.locked !== false)
    if (win) lyricWin.webContents.send('lyric:style', settings.lyricStyle)
  })
  lyricWin.on('moved', () => {
    try {
      const [x, y] = lyricWin.getPosition()
      settings.lyricWin = { ...settings.lyricWin, x, y }
      saveSettings(DATA_DIR, settings)
    } catch {}
  })
  lyricWin.on('closed', () => { lyricWin = null })
  send('lyric:window-state', { open: true, locked: settings.lyricWin?.locked !== false })
}

function applyLyricLock(locked) {
  settings.lyricWin = { ...(settings.lyricWin || {}), locked }
  saveSettings(DATA_DIR, settings)
  if (lyricWin && !lyricWin.isDestroyed()) {
    lyricWin.setIgnoreMouseEvents(locked, { forward: true })
    lyricWin.setAlwaysOnTop(true, 'screen-saver')
  }
  send('lyric:window-state', { open: !!lyricWin, locked })
}

function closeLyricWindow() {
  if (lyricWin && !lyricWin.isDestroyed()) lyricWin.destroy()
  lyricWin = null
  send('lyric:window-state', { open: false, locked: false })
}

// ---- Mini 悬浮窗（M4）----
function createMiniWindow() {
  if (miniWin && !miniWin.isDestroyed()) {
    miniWin.show()
    return
  }
  const st = settings.miniWin || {}
  const folded = !!st.folded
  miniWin = new BrowserWindow({
    width: folded ? 64 : 340,
    height: folded ? 64 : 96,
    x: st.x ?? undefined,
    y: st.y ?? undefined,
    frame: false,
    transparent: true,
    hasShadow: true,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), backgroundThrottling: false }
  })
  miniWin.setAlwaysOnTop(true, 'floating')
  miniWin.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'mini-window' })
  miniWin.once('ready-to-show', () => {
    miniWin.show()
    send('mini:window-state', { open: true, folded })
  })
  // 拖动 + 贴边吸附 + 位置记忆
  miniWin.on('moved', () => {
    try {
      const b = miniWin.getBounds()
      const displays = screen.getAllDisplays()
      const snap = 18
      let nx = b.x
      let ny = b.y
      const nearLeft = Math.abs(b.x - d0x(displays)) < snap
      const nearRight = displays.some((d) => Math.abs(b.x + b.width - d.workArea.x - d.workArea.width) < snap)
      const nearTop = Math.abs(b.y - d0y(displays)) < snap
      const nearBottom = displays.some((d) => Math.abs(b.y + b.height - d.workArea.y - d.workArea.height) < snap)
      if (nearLeft) nx = d0x(displays)
      if (nearRight) nx = maxRight(displays) - b.width
      if (nearTop) ny = d0y(displays)
      if (nearBottom) ny = maxBottom(displays) - b.height
      if (nx !== b.x || ny !== b.y) miniWin.setPosition(nx, ny)
      settings.miniWin = { ...(settings.miniWin || {}), x: nx, y: ny }
      saveSettings(DATA_DIR, settings)
    } catch {}
  })
  miniWin.on('closed', () => { miniWin = null })
}
function d0x(displays) { return Math.min(...displays.map((d) => d.workArea.x)) }
function d0y(displays) { return Math.min(...displays.map((d) => d.workArea.y)) }
function maxRight(displays) { return Math.max(...displays.map((d) => d.workArea.x + d.workArea.width)) }
function maxBottom(displays) { return Math.max(...displays.map((d) => d.workArea.y + d.workArea.height)) }

function closeMiniWindow() {
  if (miniWin && !miniWin.isDestroyed()) miniWin.destroy()
  miniWin = null
  send('mini:window-state', { open: false, folded: false })
}

function setMiniFolded(folded) {
  settings.miniWin = { ...(settings.miniWin || {}), folded: !!folded }
  saveSettings(DATA_DIR, settings)
  if (miniWin && !miniWin.isDestroyed()) {
    const b = miniWin.getBounds()
    const w = folded ? 64 : 340
    const h = folded ? 64 : 96
    miniWin.setMinimumSize(w, h)
    miniWin.setBounds({ x: b.x, y: b.y, width: w, height: h })
    miniWin.webContents.send('mini:folded', folded)
  }
  send('mini:window-state', { open: !!miniWin, folded: !!folded })
}

function createWindow() {
  bootLog('createWindow: 开始建窗')
  // Win11 亚克力实验开关（settings.appearance.acrylic）：创建窗口时定死，改动需重启生效
  const wantAcrylic = !!(settings && (settings as any).appearance?.acrylic)
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 640,
    title: '音匣 YinXia',
    backgroundColor: wantAcrylic ? '#00000000' : '#F2F7FF',
    backgroundMaterial: wantAcrylic ? 'acrylic' : 'auto',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // 音乐播放器最常被最小化：不关掉节流的话，rAF/定时器会被压到 1Hz，
      // 无缝衔接的换轨判定和歌词同步都会停摆（声音还在响，界面不动）。
      backgroundThrottling: false
    }
  } as any)
  win.once('ready-to-show', () => win.show())
  win.on('closed', () => { win = null })
  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

async function scanAllFolders() {
  if (scanning) return { busy: true }
  scanning = true
  try {
    // 自愈：过滤不存在/畸形的历史条目，并同步 folders 表
    const valid = liveFolders()
    if (valid.length !== settings.folders.length) {
      const dropped = settings.folders.length - valid.length
      settings.folders = valid.map((f) => normalize(f))
      db.prepare('DELETE FROM folders').run()
      const insF = db.prepare('INSERT OR IGNORE INTO folders(path, watch, added_at) VALUES(?,1,?)')
      for (const f of settings.folders) insF.run(f, new Date().toISOString())
      saveSettings(DATA_DIR, settings)
      bootLog(`scan: 清理无效目录条目 ${dropped} 个`)
    } else {
      settings.folders = valid.map((f) => normalize(f))
    }
    const report = await scanFolders(db, settings.folders, COVERS_DIR, (p) => send('scan:progress', p))
    saveSettings(DATA_DIR, settings)
    // D3：扫描后歌词自动配对
    const lyr = autoPairLyrics(db, settings)
    startWatcher(db, liveFolders(), COVERS_DIR, (ev) => send('library:event', ev))
    send('scan:done', report)
    send('lyric:paired', lyr)
    return report
  } finally {
    scanning = false
  }
}

/**
 * 引擎B 无缝衔接：预解码槽。
 *
 * 思路与引擎A 的「预载下一个 <audio>」一致——当前曲目快播完时，主进程提前把下一首
 * 的 ffmpeg 解出来，先攒在内存里（攒满就 pause 子进程 stdout 让 ffmpeg 自己阻塞），
 * 等当前曲目的解码流自然结束时，把攒下的 PCM 直接续进同一个环形缓冲，
 * 渲染层监听不到 decode-end，也就没有 0.6~1s 的空档。
 */
type FeedSlot = {
  path: string
  rate: number
  pump: { kill: () => void; proc?: any }
  chunks: Buffer[]
  bytes: number
  streaming: boolean
  ended: boolean
  /** 背压记账：已下发给渲染层的字节，与渲染层回报的已播帧数比较 */
  sentBytes: number
  ackedBase: number
  pausedForBackpressure: boolean
  endInfo?: { code: number; stderr?: string }
  dropLogged?: boolean
  firstLogged?: boolean
  send: (channel: string, payload: any) => void
}

const PREROLL_MAX_BYTES = 6 * 1024 * 1024 // ≈15 秒 48k 立体声 f32
// 背压水位（字节）：ffmpeg 解 DSD 能跑到 20~30 倍速，不加背压会把 21 秒的环形缓冲灌爆，
// write() 直接丢帧 → 117 秒的歌只响 21 秒。高水位约 8 秒音频，低水位约 2 秒。
const PACE_HIGH = 3 * 1024 * 1024
const PACE_LOW = 768 * 1024
let lastAckFrames = 0
let gaplessTimer: NodeJS.Timeout | null = null

function killSlot(slot: FeedSlot | null) {
  if (!slot) return
  try {
    slot.pump.kill()
  } catch {}
}

function stopDecode() {
  killSlot(liveFeed)
  killSlot(preFeed)
  liveFeed = null
  preFeed = null
  if (gaplessTimer) {
    clearTimeout(gaplessTimer)
    gaplessTimer = null
  }
  decodeToken++
  engineC.stop() // 引擎C 的泵与独占流一并停掉（与引擎B 同一开关）
}

// ---------------- M5.1 转换中心：任务队列 ----------------
type ConvertOpts = {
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
type ConvertJob = {
  id: number
  dbId: number
  trackId: number
  title: string
  input: string
  output: string
  format: string
  opts: ConvertOpts
  status: 'queued' | 'running' | 'done' | 'error' | 'canceled'
  progress: number
  error?: string | null
  duration: number
  size: number
  verified?: boolean
  problems?: string[]
}

const convertQueue: ConvertJob[] = []
let convertActive: ConvertJob | null = null
let convertKill: (() => void) | null = null

function emitConvert(job: ConvertJob) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send('convert:progress', job)
  }
}

function persistConvert(job: ConvertJob) {
  try {
    db.prepare('UPDATE jobs SET status=?, progress=?, out_path=?, error=? WHERE id=?').run(
      job.status, job.progress, job.output || null, job.error || null, job.dbId
    )
  } catch (err) {
    bootLog('convert: 落库失败 ' + (err as Error).message)
  }
}

/** 把一首歌塞进转换队列（同步建 DB 行，返回 job） */
function enqueueConvert(trackId: number, opts: ConvertOpts): ConvertJob | { error: string } {
  const fmt = formatOf(opts.format)
  if (!fmt) return { error: '不支持的目标格式' }
  const tr = db.prepare('SELECT id, title, path, duration_s FROM tracks WHERE id=?').get(trackId) as any
  if (!tr) return { error: '曲目不存在' }
  const output = outputPathFor(tr.path, opts.format, opts.outDir || null)
  const payload = JSON.stringify({ trackId, title: tr.title, opts })
  const info = db.prepare(
    "INSERT INTO jobs (kind, payload_json, status, progress, out_path, created_at) VALUES ('convert', ?, 'queued', 0, ?, ?)"
  ).run(payload, null, new Date().toISOString())
  const job: ConvertJob = {
    id: Number(info.lastInsertRowid),
    dbId: Number(info.lastInsertRowid),
    trackId,
    title: tr.title || tr.path.split(/[\\/]/).pop(),
    input: tr.path,
    output,
    format: opts.format,
    opts,
    status: 'queued',
    progress: 0,
    duration: tr.duration_s || 0,
    size: 0
  }
  convertQueue.push(job)
  emitConvert(job)
  void pumpConvert()
  return job
}

async function pumpConvert() {
  if (convertActive) return
  const job = convertQueue.find((j) => j.status === 'queued')
  if (!job) return
  convertActive = job
  job.status = 'running'
  job.progress = 0
  persistConvert(job)
  emitConvert(job)
  bootLog(`convert: 开始 ${job.title} → ${formatOf(job.format)?.label} ${job.output.split(/[\\/]/).pop()}`)

  let lastEmit = 0
  const onProgress = (p: number) => {
    job.progress = p
    const now = Date.now()
    if (now - lastEmit > 120 || p >= 1) {
      lastEmit = now
      emitConvert(job)
    }
  }

  // 源信息（时长兜底 + 无损校验基准）
  let srcFmt: any = null
  try {
    const src = await parseAudioMeta(job.input, { duration: true })
    srcFmt = src.format
    if (!job.duration && src.format.duration) job.duration = src.format.duration
  } catch {
    /* 源读不出就只比时长（可能为 0），不阻塞转换 */
  }

  const res = await convertOne(
    ffmpegPath(),
    {
      input: job.input,
      output: job.output,
      format: job.format,
      bitrate: job.opts.bitrate ?? undefined,
      sampleFmt: job.opts.vbr ? 'vbr' : 'cbr',
      sampleRate: job.opts.sampleRate ?? null,
      bitDepth: job.opts.bitDepth ?? null,
      channels: job.opts.channels ?? null,
      withCover: true
    },
    { durationSec: job.duration, onProgress, onSpawn: (h: { kill: () => void }) => (convertKill = h.kill) }
  )
  convertKill = null

  if (!res.ok) {
    job.status = 'error'
    job.error = res.error || '转码失败'
    job.progress = 0
  } else {
    job.size = fileSize(job.output)
    // 无损目标默认回读校验（时长 + 位深/采样率不降级）
    if (job.opts.verify !== false && !formatOf(job.format)?.lossy) {
      try {
        const dst = await parseAudioMeta(job.output, { duration: true })
        const ref = {
          duration: job.duration || null,
          // 用户显式指定过的维度不与源比较（选了 16bit 就说明愿意降）
          bitDepth: job.opts.bitDepth ? null : srcFmt?.bitsPerSample ?? null,
          sampleRate: job.opts.sampleRate ? null : srcFmt?.sampleRate ?? null
        }
        let problems = verifyLossless(ref, dst.format)
        // 时长不符先别急着判死：小众容器（TTA/WMA）的头部时长常和真实解码时长不一致，
        // 用 ffmpeg 快路探测做仲裁，谁对听谁的。
        if (problems.some((p) => p.includes('时长不符')) && job.duration) {
          const [srcDur, dstDur] = await Promise.all([
            probeDuration(ffmpegPath(), job.input),
            probeDuration(ffmpegPath(), job.output)
          ])
          if (srcDur && dstDur && Math.abs(srcDur - dstDur) <= 0.3) {
            problems = problems.filter((p) => !p.includes('时长不符'))
            // 顺手把库里不准的时长修了
            if (Math.abs(srcDur - (job.duration || 0)) > 0.5) {
              db.prepare('UPDATE tracks SET duration_s=? WHERE id=?').run(srcDur, job.trackId)
            }
          }
        }
        job.problems = problems
        job.verified = problems.length === 0
        if (problems.length) bootLog(`convert: 校验异常 ${job.title} — ${problems.join('；')}`)
      } catch (err) {
        job.verified = false
        job.problems = ['目标文件回读失败：' + (err as Error).message]
      }
    }
    job.status = 'done'
    job.progress = 1
    // 可选：转换成功后把原文件丢进回收站（默认保留）
    if (job.opts.keepOriginal === false) {
      try {
        await shell.trashItem(job.input)
        db.prepare('UPDATE tracks SET missing=1 WHERE id=?').run(job.trackId)
      } catch (err) {
        bootLog('convert: 原文件进回收站失败 ' + (err as Error).message)
      }
    }
  }
  persistConvert(job)
  emitConvert(job)
  bootLog(`convert: ${job.status === 'done' ? '完成' : '失败'} ${job.title}${job.error ? ' — ' + job.error : ''}`)
  convertActive = null
  void pumpConvert() // 继续下一个
}

function makeTray(iconDataUrl) {
  if (tray) return
  try {
    const img = nativeImage.createFromDataURL(iconDataUrl)
    tray = new Tray(img.resize({ width: 16, height: 16 }))
    tray.setToolTip('音匣 YinXia')
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示音匣', click: () => { if (win) { win.show(); win.focus() } } },
      { label: '播放 / 暂停', click: () => send('tray:action', 'toggle') },
      { label: '上一首', click: () => send('tray:action', 'prev') },
      { label: '下一首', click: () => send('tray:action', 'next') },
      { label: '桌面歌词', type: 'checkbox', checked: !!lyricWin, click: (item) => {
        if (item.checked) { if (!lyricWin) createLyricWindow() } else closeLyricWindow()
      } },
      { label: 'Mini 悬浮窗', type: 'checkbox', checked: !!miniWin, click: (item) => {
        if (item.checked) { if (!miniWin) createMiniWindow() } else closeMiniWindow()
      } },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() }
    ]))
    tray.on('click', () => { if (win) { win.show(); win.focus() } })
    bootLog('tray: 托盘已创建')
  } catch (err) {
    bootLog('tray: 创建失败 ' + err.message)
  }
}

function registerIpc() {
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    dataDir: DATA_DIR,
    electron: process.versions.electron,
    node: process.versions.node,
    ffmpeg: !!ffmpegPath()
  }))

  ipcMain.handle('settings:get', () => settings)
  ipcMain.handle('settings:set', (_e, patch) => {
    settings = saveSettings(DATA_DIR, { ...settings, ...patch })
    // 外观变更广播到所有窗口（主窗也自听，保证 mini/设置双入口一致）
    if (patch && typeof patch === 'object' && 'appearance' in patch) {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) w.webContents.send('appearance:changed', settings.appearance)
      }
    }
    return settings
  })

  ipcMain.handle('lib:pick-folder', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择音乐文件夹',
      properties: ['openDirectory']
    })
    return r.canceled ? null : r.filePaths[0]
  })

  ipcMain.handle('lib:add-folder', async (_e, folder) => {
    bootLog(`add-folder: 请求 ${String(folder)}`)
    if (!folder) {
      bootLog('add-folder: 空路径拒绝')
      return { error: 'no-folder' }
    }
    const norm = normalize(folder)
    if (!existsSync(norm)) {
      bootLog(`add-folder: 目录不存在 ${norm}`)
      return { error: 'not-exists', folder: norm }
    }
    if (!settings.folders.some((f) => f.toLowerCase() === norm.toLowerCase())) {
      settings.folders.push(norm)
      db.prepare('INSERT OR IGNORE INTO folders(path, watch, added_at) VALUES(?,1,?)')
        .run(norm, new Date().toISOString())
    }
    try {
      const report = await scanAllFolders()
      bootLog(`add-folder: 扫描完成 scanned=${report?.scanned} added=${report?.added} failed=${report?.failed}`)
      return report
    } catch (err) {
      bootLog(`add-folder: 扫描异常 ${String((err as Error)?.message || err)}`)
      return { error: 'scan-failed', message: String((err as Error)?.message || err) }
    }
  })

  ipcMain.handle('lib:rescan', async () => {
    try {
      const report = await scanAllFolders()
      bootLog(`rescan: 完成 scanned=${report?.scanned} added=${report?.added} failed=${report?.failed}`)
      return report
    } catch (err) {
      bootLog(`rescan: 异常 ${String((err as Error)?.message || err)}`)
      return { error: 'scan-failed', message: String((err as Error)?.message || err) }
    }
  })
  // ---------- 0.5.0：本地文件夹管理 ----------
  ipcMain.handle('lib:folders', () => listFolderRoots(db, settings))
  ipcMain.handle('lib:folder-tree', (_e, root) => folderTree(db, String(root || '')))
  ipcMain.handle('lib:folder-rescan', async (_e, root) => {
    try {
      const report = await rescanRoot(db, String(root || ''), COVERS_DIR, (p) => send('scan:progress', p))
      send('scan:done', report)
      const lyr = autoPairLyrics(db, settings)
      if (lyr?.paired) send('lyric:paired', lyr)
      bootLog(`folder-rescan: ${root} scanned=${report?.scanned} added=${report?.added}`)
      return report
    } catch (err) {
      bootLog(`folder-rescan: 异常 ${String((err as Error)?.message || err)}`)
      return { error: 'scan-failed', message: String((err as Error)?.message || err) }
    }
  })
  ipcMain.handle('lib:folder-remove', (_e, root, opts) => {
    const r = removeFolderRoot(db, DATA_DIR, settings, String(root || ''), opts || {})
    saveSettings(DATA_DIR, settings)
    try {
      startWatcher(db, liveFolders(), COVERS_DIR, (ev) => send('library:event', ev))
    } catch {
      /* 监视器重启失败不影响移除结果 */
    }
    bootLog(`folder-remove: ${root} 记录 ${r.removedTracks} 条`)
    send('library:event', { kind: 'folders-changed', folder: root })
    return r
  })
  ipcMain.handle('lib:folder-open', async (_e, root) => {
    if (!root || !existsSync(String(root))) return { error: 'not-exists' }
    const msg = await shell.openPath(String(root))
    return msg ? { error: msg } : { ok: true }
  })
  ipcMain.handle('lib:reveal', (_e, filePath) => {
    if (filePath && existsSync(String(filePath))) shell.showItemInFolder(String(filePath))
    return true
  })

  // ---------- 0.5.0：封面检索 / 导入 / 人工改选 ----------
  ipcMain.handle('cover:search', async (_e, track) => {
    try {
      return await searchOnline(track || {}, { limit: 8 })
    } catch (err) {
      bootLog(`cover:search 失败 ${String((err as Error)?.message || err)}`)
      return { error: 'search-failed', message: String((err as Error)?.message || err), candidates: [] }
    }
  })
  ipcMain.handle('cover:apply', async (_e, payload) => {
    const { trackId, url, coverUrl, source } = payload || {}
    const target = url || coverUrl
    if (!trackId || !target) return { error: 'bad-args' }
    try {
      const file = await downloadCover(String(target), COVERS_DIR)
      applyCoverPath(db, trackId, file, { source: source || 'online', manual: 1 })
      return { ok: true, row: getTrack(db, trackId) }
    } catch (err) {
      bootLog(`cover:apply 失败 ${String((err as Error)?.message || err)}`)
      return { error: 'download-failed', message: String((err as Error)?.message || err) }
    }
  })
  ipcMain.handle('cover:upload', async (_e, trackId) => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择封面图片',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }]
    })
    if (r.canceled || !r.filePaths[0]) return { canceled: true }
    try {
      const file = importLocalCover(r.filePaths[0], COVERS_DIR)
      applyCoverPath(db, trackId, file, { source: 'local', manual: 1 })
      return { ok: true, row: getTrack(db, trackId) }
    } catch (err) {
      return { error: 'import-failed', message: String((err as Error)?.message || err) }
    }
  })
  ipcMain.handle('cover:clear', (_e, trackId) => {
    clearCover(db, trackId)
    return { ok: true, row: getTrack(db, trackId) }
  })
  ipcMain.handle('cover:auto-one', async (_e, trackId) => {
    try {
      return await autoCoverForTrack(db, trackId, COVERS_DIR)
    } catch (err) {
      return { error: 'search-failed', message: String((err as Error)?.message || err), candidates: [] }
    }
  })
  ipcMain.handle('cover:batch', async (_e, opts) => {
    coverBatchCancel = false
    try {
      const stat = await batchAutoCover(db, COVERS_DIR, {
        ...(opts || {}),
        onProgress: (p) => send('cover:progress', p),
        shouldStop: () => coverBatchCancel
      })
      send('cover:done', stat)
      return stat
    } catch (err) {
      const out = { error: 'batch-failed', message: String((err as Error)?.message || err) }
      send('cover:done', out)
      return out
    }
  })
  ipcMain.handle('cover:cancel', () => {
    coverBatchCancel = true
    return true
  })
  ipcMain.handle('media:duration', (_e, path) => probeDuration(ffmpegPath(), path))
  ipcMain.handle('lib:list', (_e, q) => queryTracks(db, q))
  ipcMain.handle('lib:sorts', () => SORT_KEYS)
  ipcMain.handle('lib:rate', (_e, id, rating) => { setRating(db, id, rating); return getTrack(db, id) })
  ipcMain.handle('lib:fav', (_e, id, fav) => { setFavorite(db, id, fav); return getTrack(db, id) })
  ipcMain.handle('lib:get', (_e, id) => getTrack(db, id))
  // 播放前用 ffmpeg 补测到的时长回写，让列表/排序立刻有值（不必等重扫）
  ipcMain.handle('lib:duration', (_e, id, dur) => {
    const d = Number(dur)
    if (!Number.isFinite(d) || d <= 0) return false
    db.prepare('UPDATE tracks SET duration_s=? WHERE id=?').run(d, id)
    return true
  })

  ipcMain.handle('stats:play-start', (_e, id) => { recordPlayStart(db, id); return getTrack(db, id) })
  ipcMain.handle('stats:play-end', (_e, id, playedMs, completed) => {
    recordPlayEnd(db, id, playedMs, completed)
    return getTrack(db, id)
  })

  // ---- 引擎B（ffmpeg→PCM）----
  /** 起一个解码槽：流式（立即推给渲染层）或预解码（先攒着） */
  function startFeed(
    slot: Omit<FeedSlot, 'chunks' | 'bytes' | 'ended'>,
    file: string,
    rate: number,
    seekSec: number
  ): FeedSlot {
    const s: FeedSlot = { ...slot, rate, chunks: [], bytes: 0, ended: false, sentBytes: 0, ackedBase: Math.round(seekSec * rate), pausedForBackpressure: false }
    s.pump = startDecodePump(
      ffmpegPath()!,
      file,
      rate,
      (chunk) => {
        // 身份校验：槽已被替换/停止就丢弃
        if (s !== liveFeed && s !== preFeed) {
          if (!s.dropLogged) {
            s.dropLogged = true
            bootLog(`feed: 丢弃 ${file}（槽已失效 live=${!!liveFeed} pre=${!!preFeed}）`)
          }
          return
        }
        if (s.streaming) {
          s.send('player:pcm', chunk)
          s.sentBytes += chunk.length
          // 背压：下发量超过「已播量 + 高水位」就压住 ffmpeg，等渲染层 ack 再放行
          const playedBytes = Math.max(0, lastAckFrames - s.ackedBase) * 8
          if (!s.pausedForBackpressure && s.sentBytes - playedBytes > PACE_HIGH) {
            s.pausedForBackpressure = true
            s.pump.proc?.stdout?.pause()
          }
          return
        }
        s.chunks.push(chunk)
        s.bytes += chunk.length
        // 攒满就压住 ffmpeg（stdout 反压），避免预解码吃掉几百 MB 内存
        if (s.bytes >= PREROLL_MAX_BYTES) s.pump.proc?.stdout?.pause()
      },
      (info) => {
        bootLog(`feed: 结束 ${file.split(/[\\/]/).pop()} code=${info.code}${info.stderr ? ' err=' + String(info.stderr).slice(0, 140) : ''} live=${s === liveFeed} pre=${s === preFeed}`)
        if (s !== liveFeed && s !== preFeed) return
        s.ended = true
        s.endInfo = info
        if (s === preFeed) return // 预解码结束：静候接缝，别惊动渲染层
        // 当前曲目解完：若下一首已预解码就绪 → 接缝，渲染层收不到 decode-end
        if (info.code === 0 && preFeed && !preFeed.streaming) {
          const next = preFeed
          preFeed = null
          next.streaming = true
          next.ackedBase = lastAckFrames // 接缝处重新对齐已播基点
          next.pausedForBackpressure = false
          for (const c of next.chunks) next.send('player:pcm', c)
          next.chunks = []
          next.bytes = 0
          next.pump.proc?.stdout?.resume?.()
          liveFeed = next
          // 缓冲里还压着上一首的尾巴（背压水位≈数秒），元数据切换要按「还能播多久」延后，
          // 否则标题先变、耳朵里还是上一首。
          const pendingBytes = Math.max(0, s.sentBytes - Math.max(0, lastAckFrames - s.ackedBase) * 8)
          const delayMs = Math.min(15000, Math.round((pendingBytes / 8 / (s.rate || 48000)) * 1000))
          bootLog(`gapless: 接缝 ${next.path.split(/[\\/]/).pop()}（元数据延后 ${delayMs}ms）`)
          if (gaplessTimer) clearTimeout(gaplessTimer)
          gaplessTimer = setTimeout(() => {
            gaplessTimer = null
            next.send('player:gapless', { path: next.path })
          }, Math.max(0, delayMs))
          // 下一首若已整首解完（短曲/预解码跑到底），补一个结束信号，否则永远等不到结束
          if (next.ended) next.send('player:decode-end', next.endInfo)
          return
        }
        if (s === liveFeed) liveFeed = null
        s.send('player:decode-end', info)
      },
      { seekSec }
    )
    return s
  }

  ipcMain.handle('player:decode', (e, payload) => {
    const { path: file, format, sampleRate, seekSec, force } = payload || {}
    stopDecode()
    const ff = ffmpegPath()
    if (!ff) return { ok: false, reason: 'no-ffmpeg' }
    if (!force && !needsEngineB(format)) return { ok: false, reason: 'not-engine-b-format' }
    liveFeed = startFeed(
      { path: file, rate: sampleRate || 48000, pump: { kill() {} }, streaming: true, send: (ch, p) => !e.sender.isDestroyed() && e.sender.send(ch, p) },
      file,
      sampleRate || 48000,
      seekSec || 0
    )
    bootLog(`decode: 引擎B启动 ${file} seek=${seekSec || 0} rate=${sampleRate}`)
    return { ok: true, engine: 'B' }
  })

  /** 预解码下一首（不推流，先攒着）；同一首重复请求直接复用 */
  ipcMain.handle('player:preroll', (e, payload) => {
    const { path: file, sampleRate } = payload || {}
    if (!file) return { ok: false, reason: 'no-path' }
    if (preFeed && preFeed.path === file) return { ok: true, reused: true }
    killSlot(preFeed)
    preFeed = null
    const ff = ffmpegPath()
    if (!ff) return { ok: false, reason: 'no-ffmpeg' }
    preFeed = startFeed(
      { path: file, rate: sampleRate || 48000, pump: { kill() {} }, streaming: false, send: (ch, p) => !e.sender.isDestroyed() && e.sender.send(ch, p) },
      file,
      sampleRate || 48000,
      0
    )
    bootLog(`preroll: 预解码 ${file}`)
    return { ok: true }
  })
  ipcMain.on('player:stop-decode', () => stopDecode())

  /** 渲染层回报「已播帧数」，用于给 ffmpeg 放行（背压） */
  ipcMain.on('player:ack', (_e, frames) => {
    const f = Number(frames)
    if (!Number.isFinite(f) || f <= 0) return
    lastAckFrames = f
    const s = liveFeed
    if (s && s.pausedForBackpressure) {
      const playedBytes = Math.max(0, lastAckFrames - s.ackedBase) * 8
      if (s.sentBytes - playedBytes < PACE_LOW) {
        s.pausedForBackpressure = false
        s.pump.proc?.stdout?.resume?.()
      }
    }
  })

  // ---- M5.1 转换中心 ----
  ipcMain.handle('convert:formats', () => FORMATS)
  ipcMain.handle('convert:start', (_e, payload) => {
    const ids: number[] = Array.isArray(payload?.ids) ? payload.ids : []
    const opts: ConvertOpts = payload?.opts || { format: 'mp3' }
    if (!ids.length) return { queued: 0, errors: ['没有选中曲目'] }
    const errors: string[] = []
    let queued = 0
    for (const id of ids) {
      const r = enqueueConvert(Number(id), opts)
      if ('error' in r) errors.push(`${id}: ${r.error}`)
      else queued++
    }
    return { queued, errors }
  })
  ipcMain.handle('convert:queue', () => {
    // 内存里有的用内存态（带实时进度），历史任务从库补
    const rows = db.prepare(
      "SELECT id, payload_json, status, progress, out_path, error, created_at FROM jobs WHERE kind='convert' ORDER BY id DESC LIMIT 200"
    ).all() as any[]
    const mem = new Map(convertQueue.map((j) => [j.dbId, j]))
    return rows.map((r) => {
      const live = mem.get(r.id)
      if (live) return { ...live, createdAt: r.created_at }
      let payload: any = {}
      try { payload = JSON.parse(r.payload_json || '{}') } catch {}
      return {
        id: r.id, dbId: r.id, trackId: payload.trackId, title: payload.title || '',
        input: '', output: r.out_path || '', format: payload.opts?.format || '',
        opts: payload.opts || {}, status: r.status, progress: r.progress,
        error: r.error, duration: 0, size: 0, createdAt: r.created_at
      }
    })
  })
  ipcMain.handle('convert:cancel', (_e, jobId) => {
    const id = Number(jobId)
    const job = convertQueue.find((j) => j.dbId === id)
    if (!job) return false
    if (job.status === 'running' && convertActive === job) {
      convertKill?.()
      job.status = 'canceled'
      job.error = '已取消'
      convertActive = null
      persistConvert(job)
      emitConvert(job)
      void pumpConvert()
      return true
    }
    if (job.status === 'queued') {
      job.status = 'canceled'
      job.error = '已取消'
      persistConvert(job)
      emitConvert(job)
      return true
    }
    return false
  })
  ipcMain.handle('convert:pick-dir', async () => {
    const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    return r.canceled || !r.filePaths.length ? null : r.filePaths[0]
  })
  ipcMain.handle('convert:clear-finished', () => {
    for (let i = convertQueue.length - 1; i >= 0; i--) {
      const s = convertQueue[i].status
      if (s === 'done' || s === 'error' || s === 'canceled') convertQueue.splice(i, 1)
    }
    db.prepare("DELETE FROM jobs WHERE kind='convert' AND status IN ('done','error','canceled')").run()
    return true
  })

  // ---- M5.2 剪辑工作台：波形 ----
  ipcMain.handle('wave:peaks', async (e, payload) => {
    const file = String(payload?.path || '')
    const buckets = Math.min(8000, Math.max(200, Number(payload?.buckets) || 1600))
    if (!file || !existsSync(file)) return { ok: false, reason: '文件不存在' }
    const st = statSync(file)
    const key = createHash('sha1').update(`${file}|${st.size}|${st.mtimeMs}|${buckets}`).digest('hex').slice(0, 20)
    const cacheFile = join(PEAKS_DIR, key + '.json')

    if (peaksMem.has(key)) return { ok: true, cached: true, ...peaksMem.get(key) }
    if (existsSync(cacheFile)) {
      try {
        const data = JSON.parse(readFileSync(cacheFile, 'utf8'))
        peaksMem.set(key, data)
        return { ok: true, cached: true, ...data }
      } catch {
        /* 缓存坏了就重算 */
      }
    }

    const row = db.prepare('SELECT duration_s FROM tracks WHERE path=?').get(file) as any
    const send = (ch: string, p: any) => {
      if (!e.sender.isDestroyed()) e.sender.send(ch, p)
    }
    let lastEmit = 0
    const res = await computePeaks(ffmpegPath(), file, {
      buckets,
      durationSec: row?.duration_s || null,
      onProgress: (p) => {
        const now = Date.now()
        if (now - lastEmit > 150) {
          lastEmit = now
          send('wave:progress', { path: file, progress: p })
        }
      }
    })
    if (!res.peaks.length) return { ok: false, reason: res.error || '解析失败' }
    send('wave:progress', { path: file, progress: 1 })
    const data = { peaks: res.peaks, duration: res.duration, rate: res.rate, buckets: res.buckets, ms: res.ms }
    peaksMem.set(key, data)
    try {
      mkdirSync(PEAKS_DIR, { recursive: true })
      writeFileSync(cacheFile, JSON.stringify(data), 'utf8')
    } catch (err) {
      bootLog('wave: 写缓存失败 ' + (err as Error).message)
    }
    bootLog(`wave: 峰值 ${file.split(/[\\/]/).pop()} ${res.buckets}点 ${res.ms}ms`)
    return { ok: true, cached: false, ...data }
  })

  // ---- M5.2 剪辑：选区试听 + 导出 ----
  ipcMain.handle('clip:preview', async (_e, payload) => {
    const { path: file, start, end, rate } = payload || {}
    const r = await decodeRange(ffmpegPath(), String(file || ''), {
      start: Number(start) || 0,
      end: Number(end) || 0,
      rate: Number(rate) || 48000
    })
    if (!r.ok) return { ok: false, error: r.error }
    // Buffer 直接过 IPC（结构化克隆），渲染层拿去建 AudioBuffer
    return { ok: true, data: r.data, frames: r.frames, rate: r.rate, duration: r.duration, limit: PREVIEW_LIMIT_SEC }
  })

  ipcMain.handle('clip:export', async (e, payload) => {
    const p = payload || {}
    const file = String(p.path || '')
    if (!file || !existsSync(file)) return { ok: false, error: '源文件不存在' }
    const start = Number(p.start) || 0
    const end = Number(p.end) || 0
    const tag = String(p.tag || '剪辑')
    // 铃声模板的 40 秒截断在 core（buildClipArgs）里做，这里不再重复
    if (end - start < 0.05) return { ok: false, error: '选区太短（至少 0.05 秒）' }
    const output = clipOutputPath(file, String(p.format || 'mp3'), p.outDir || null, { tag })
    const send = (ch: string, d: any) => {
      if (!e.sender.isDestroyed()) e.sender.send(ch, d)
    }
    let lastEmit = 0
    const r = await exportClip(
      ffmpegPath(),
      {
        input: file,
        output,
        format: String(p.format || 'mp3'),
        start,
        end,
        bitrate: p.bitrate ?? null,
        vbr: !!p.vbr,
        bitDepth: p.bitDepth ?? null,
        sampleRate: p.sampleRate ?? null,
        channels: p.channels ?? null,
        fadeIn: p.fadeIn ?? 0,
        fadeOut: p.fadeOut ?? 0,
        gainDb: p.gainDb ?? 0,
        tag,
        withCover: p.withCover !== false
      },
      {
        onProgress: (v) => {
          const now = Date.now()
          if (now - lastEmit > 120 || v >= 1) {
            lastEmit = now
            send('clip:progress', { progress: v })
          }
        }
      }
    )
    if (!r.ok) {
      bootLog(`clip: 导出失败 ${output.split(/[\\/]/).pop()} — ${r.error}`)
      return { ok: false, error: r.error }
    }
    bootLog(`clip: 导出完成 ${output.split(/[\\/]/).pop()} ${(r.size / 1024).toFixed(0)}KB`)

    // 可选：导出后自动入库（只扫这一首所在目录，不动整库）
    let imported = 0
    if (p.autoImport) {
      try {
        const dir = output.replace(/[\\/][^\\/]+$/, '')
        const rep = await scanFolders(db, [dir], COVERS_DIR, () => {})
        imported = rep.added || 0
        send('library:event', { type: 'scan', file: output })
      } catch (err) {
        bootLog('clip: 自动入库失败 ' + (err as Error).message)
      }
    }
    return { ok: true, outPath: output, size: r.size, imported }
  })

  // ---- M5.2 编辑轨：多段拼接导出 ----
  ipcMain.handle('clip:timeline-export', async (e, payload) => {
    const p = payload || {}
    const segments = (Array.isArray(p.segments) ? p.segments : []).map((s: any) => ({
      path: String(s.path || ''),
      title: String(s.title || ''),
      start: Number(s.start) || 0,
      end: Number(s.end) || 0
    }))
    if (!segments.length) return { ok: false, error: '编辑轨是空的' }
    for (const s of segments) {
      if (!existsSync(s.path)) return { ok: false, error: '片段源文件不存在：' + s.path.split(/[\\/]/).pop() }
    }
    const base = segments[0].path
    const tag = String(p.tag || (segments.length > 1 ? '拼接' : '剪辑'))
    const output = clipOutputPath(base, String(p.format || 'mp3'), p.outDir || null, { tag })
    const send = (ch: string, d: any) => {
      if (!e.sender.isDestroyed()) e.sender.send(ch, d)
    }
    let lastEmit = 0
    const r = await exportTimeline(
      ffmpegPath(),
      {
        segments,
        output,
        format: String(p.format || 'mp3'),
        bitrate: p.bitrate ?? null,
        vbr: !!p.vbr,
        bitDepth: p.bitDepth ?? null,
        sampleRate: p.sampleRate ?? null,
        channels: p.channels ?? null,
        fadeIn: p.fadeIn ?? 0,
        fadeOut: p.fadeOut ?? 0,
        gainDb: p.gainDb ?? 0
      },
      {
        onProgress: (v) => {
          const now = Date.now()
          if (now - lastEmit > 120 || v >= 1) {
            lastEmit = now
            send('clip:progress', { progress: v })
          }
        }
      }
    )
    if (!r.ok) {
      bootLog(`clip: 编辑轨导出失败 — ${r.error}`)
      return { ok: false, error: r.error }
    }
    bootLog(`clip: 编辑轨导出完成 ${output.split(/[\\/]/).pop()} ${r.segments}段 ${r.duration.toFixed(1)}s`)
    let imported = 0
    if (p.autoImport) {
      try {
        const dir = output.replace(/[\\/][^\\/]+$/, '')
        const rep = await scanFolders(db, [dir], COVERS_DIR, () => {})
        imported = rep.added || 0
        send('library:event', { type: 'scan', file: output })
      } catch (err) {
        bootLog('clip: 自动入库失败 ' + (err as Error).message)
      }
    }
    return { ok: true, outPath: output, size: r.size, imported, duration: r.duration, segments: r.segments }
  })

  // ---- M5.2 剪辑工程：存库继续编辑 / 导出导入 .yxproj ----
  ipcMain.handle('clip:project-save', (_e, payload) => {
    try {
      const p = saveProject(db, payload || {})
      bootLog(`project: 已保存「${p.name}」 ${p.segCount}段 ${p.total.toFixed(1)}s`)
      return { ok: true, project: p }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })
  ipcMain.handle('clip:project-list', () => listProjects(db))
  ipcMain.handle('clip:project-load', (_e, id) => {
    const p = loadProject(db, Number(id))
    return p ? { ok: true, project: p } : { ok: false, error: '工程不存在' }
  })
  ipcMain.handle('clip:project-delete', (_e, id) => ({ ok: deleteProject(db, Number(id)) }))

  ipcMain.handle('clip:project-export', async (_e, payload) => {
    const id = Number(typeof payload === 'object' ? payload?.id : payload)
    const p = loadProject(db, id)
    if (!p) return { ok: false, error: '工程不存在' }
    const safe = p.name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || '剪辑工程'
    // 传了 path 就跳过对话框（自动化/脚本用；UI 不传，走系统保存框）
    let target = typeof payload === 'object' ? String(payload?.path || '') : ''
    if (!target) {
      const r = await dialog.showSaveDialog({
        title: '导出剪辑工程',
        defaultPath: `${safe}.${PROJECT_EXT}`,
        filters: [{ name: '音匣剪辑工程', extensions: [PROJECT_EXT] }]
      })
      if (r.canceled || !r.filePath) return { ok: false, canceled: true }
      target = r.filePath
    }
    try {
      writeFileSync(target, buildProjectFile(p), 'utf8')
      bootLog(`project: 导出文件 ${target}`)
      return { ok: true, path: target }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  ipcMain.handle('clip:project-import', async (_e, payload) => {
    let file = typeof payload === 'object' ? String(payload?.path || '') : ''
    if (!file) {
      const r = await dialog.showOpenDialog({
        title: '导入剪辑工程',
        properties: ['openFile'],
        filters: [{ name: '音匣剪辑工程', extensions: [PROJECT_EXT, 'json'] }]
      })
      if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true }
      file = r.filePaths[0]
    }
    try {
      const input = parseProjectFile(readFileSync(file, 'utf8'))
      // 校验片段源文件还在（换机/删库时能提前告诉用户，而不是打开一片空白）
      const missing = input.segments.filter((s) => !existsSync(s.path)).length
      const p = saveProject(db, input)
      bootLog(`project: 导入 ${file} → 「${p.name}」${missing ? `（${missing} 段源文件缺失）` : ''}`)
      return { ok: true, project: p, missing }
    } catch (err) {
      return { ok: false, error: (err as Error).message }
    }
  })

  // ---- M2：视图 / 歌单 / 批量 / M3U8 ----
  ipcMain.handle('views:list', () => listViews(db))
  ipcMain.handle('views:save', (_e, v) => saveView(db, v))
  ipcMain.handle('views:delete', (_e, name) => deleteView(db, name))

  ipcMain.handle('pl:list', () => listPlaylists(db))
  ipcMain.handle('pl:create', (_e, name, kind, rules) =>
    createPlaylist(db, name, kind || 'manual', rules || null))
  ipcMain.handle('pl:rename', (_e, id, name) => renamePlaylist(db, id, name))
  ipcMain.handle('pl:delete', (_e, id) => deletePlaylist(db, id))
  ipcMain.handle('pl:tracks', (_e, id) => playlistTracks(db, id))
  ipcMain.handle('pl:add', (_e, id, ids) => addToPlaylist(db, id, ids))
  ipcMain.handle('pl:remove', (_e, id, ids) => removeFromPlaylist(db, id, ids))
  ipcMain.handle('pl:move', (_e, id, trackId, dir) => moveInPlaylist(db, id, trackId, dir))
  ipcMain.handle('pl:smart', (_e, id, rules) => setSmartRules(db, id, rules))

  ipcMain.handle('batch:fav', (_e, ids, fav) => batchFavorite(db, ids, fav))
  ipcMain.handle('batch:rate', (_e, ids, rating) => batchRating(db, ids, rating))
  ipcMain.handle('batch:remove', (_e, ids, opts) => removeTracks(db, ids, opts || {}))
  ipcMain.handle('stats:summary', () => statsSummary(db))

  ipcMain.handle('m3u:export', async (_e, playlistId) => {
    const r = await dialog.showSaveDialog(win, {
      title: '导出 M3U8',
      defaultPath: '歌单.m3u8',
      filters: [{ name: 'M3U8 播放列表', extensions: ['m3u8', 'm3u'] }]
    })
    if (r.canceled || !r.filePath) return null
    return { path: r.filePath, ...exportM3U(db, playlistId, r.filePath) }
  })
  ipcMain.handle('m3u:export-copy', async (_e, playlistId) => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择导出目录（含歌曲文件复制）',
      properties: ['openDirectory', 'createDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return null
    return { dir: r.filePaths[0], ...exportM3UCopy(db, playlistId, r.filePaths[0]) }
  })
  ipcMain.handle('m3u:import', async (_e, playlistId) => {
    const r = await dialog.showOpenDialog(win, {
      title: '导入 M3U8',
      filters: [{ name: 'M3U8 播放列表', extensions: ['m3u8', 'm3u'] }],
      properties: ['openFile']
    })
    if (r.canceled || !r.filePaths[0]) return null
    return { path: r.filePaths[0], ...importM3U(db, playlistId, r.filePaths[0]) }
  })

  // ---- M3：歌词 ----
  ipcMain.handle('lyric:get', (_e, trackId) => {
    const row = db.prepare("SELECT * FROM lyrics WHERE track_id=? ORDER BY CASE source WHEN 'paired' THEN 0 WHEN 'embedded' THEN 1 ELSE 2 END LIMIT 1").get(trackId)
    if (!row) return null
    const parsed = parseLyricText(row.content, row.kind === 'word' ? '.qrc' : '.lrc')
    const tr = row.translation ? parseLyricText(row.translation, '.lrc') : null
    return {
      kind: parsed?.kind === 'word' ? 'word' : 'lrc',
      lines: parsed?.lines || [],
      offset: row.offset_ms || 0,
      translation: tr?.lines || [],
      source: row.source
    }
  })
  ipcMain.handle('lyric:set-offset', (_e, trackId, deltaMs) => {
    db.prepare('UPDATE lyrics SET offset_ms=COALESCE(offset_ms,0)+? WHERE track_id=?').run(deltaMs, trackId)
    return true
  })
  ipcMain.handle('lyric:save-manual', (_e, trackId, content) => {
    db.prepare('DELETE FROM lyrics WHERE track_id=? AND source=\'paste\'').run(trackId)
    db.prepare('INSERT INTO lyrics(track_id, kind, offset_ms, source, content, created_at) VALUES(?,?,?,?,?,?)')
      .run(trackId, 'lrc', 0, 'paste', content, new Date().toISOString())
    return true
  })
  ipcMain.handle('lyric:rescan', () => autoPairLyrics(db, settings))
  ipcMain.handle('lyric:window-open', () => { createLyricWindow(); return true })
  ipcMain.handle('lyric:window-close', () => { closeLyricWindow(); return true })
  ipcMain.handle('lyric:window-lock', (_e, locked) => { applyLyricLock(!!locked); return true })
  ipcMain.on('lyric:sync', (_e, payload) => {
    if (lyricWin && !lyricWin.isDestroyed()) lyricWin.webContents.send('lyric:sync', payload)
  })
  ipcMain.on('lyric:track', (_e, payload) => {
    if (lyricWin && !lyricWin.isDestroyed()) lyricWin.webContents.send('lyric:track', payload)
  })
  ipcMain.handle('lyric:style-save', (_e, style) => {
    settings.lyricStyle = { ...settings.lyricStyle, ...style }
    saveSettings(DATA_DIR, settings)
    if (lyricWin && !lyricWin.isDestroyed()) lyricWin.webContents.send('lyric:style', settings.lyricStyle)
    send('lyric:window-state', { open: !!lyricWin, locked: settings.lyricWin?.locked !== false })
    return settings.lyricStyle
  })

  // ---- M4：Mini 悬浮窗 / 背景 ----
  ipcMain.handle('mini:window-open', () => { createMiniWindow(); return true })
  ipcMain.handle('mini:window-close', () => { closeMiniWindow(); return true })
  ipcMain.handle('mini:set-folded', (_e, folded) => { setMiniFolded(!!folded); return true })
  ipcMain.handle('mini:move', (_e, dx, dy) => {
    // 手动拖动：以窗口起点 + 累计位移定位
    if (!miniWin || !miniWin.isDestroyed() || !miniDragStart) return false
    const b = miniWin.getBounds()
    let nx = miniDragStart.x + dx
    let ny = miniDragStart.y + dy
    if (miniSnapEnabled) {
      const displays = screen.getAllDisplays()
      const snap = 18
      const nearLeft = Math.abs(nx - d0x(displays)) < snap
      const nearRight = displays.some((d) => Math.abs(nx + b.width - d.workArea.x - d.workArea.width) < snap)
      const nearTop = Math.abs(ny - d0y(displays)) < snap
      const nearBottom = displays.some((d) => Math.abs(ny + b.height - d.workArea.y - d.workArea.height) < snap)
      if (nearLeft) nx = d0x(displays)
      if (nearRight) nx = maxRight(displays) - b.width
      if (nearTop) ny = d0y(displays)
      if (nearBottom) ny = maxBottom(displays) - b.height
    }
    miniWin.setPosition(nx, ny)
    miniDragStart = { x: nx, y: ny } // 吸附后重置起点，避免回弹
    return true
  })
  ipcMain.handle('mini:drag-start', () => {
    if (!miniWin || !miniWin.isDestroyed()) return false
    const b = miniWin.getBounds()
    miniDragStart = { x: b.x, y: b.y }
    return true
  })
  ipcMain.handle('mini:drag-end', () => {
    // 拖动结束：保存位置
    if (miniWin && !miniWin.isDestroyed()) {
      try {
        const b = miniWin.getBounds()
        settings.miniWin = { ...(settings.miniWin || {}), x: b.x, y: b.y }
        saveSettings(DATA_DIR, settings)
      } catch {}
    }
    return true
  })
  ipcMain.handle('mini:menu', async (_e, pos) => {
    if (!miniWin || miniWin.isDestroyed()) return false
    const folded = !!(settings.miniWin && settings.miniWin.folded)
    const menu = Menu.buildFromTemplate([
      { label: folded ? '展开控制条' : '折叠', click: () => setMiniFolded(!folded) },
      { label: '播放 / 暂停', click: () => send('mini:action', 'toggle') },
      { label: '上一首', click: () => send('mini:action', 'prev') },
      { label: '下一首', click: () => send('mini:action', 'next') },
      { label: '收藏', click: () => send('mini:action', 'fav') },
      { type: 'separator' },
      { label: '回主窗', click: () => { if (win) { win.show(); win.focus() } } },
      { type: 'separator' },
      { label: '关闭悬浮窗', click: () => closeMiniWindow() }
    ])
    menu.popup({ window: miniWin, x: Math.round(pos?.x ?? 0), y: Math.round(pos?.y ?? 0) })
    return true
  })
  ipcMain.on('mini:state', (_e, payload) => {
    if (miniWin && !miniWin.isDestroyed()) miniWin.webContents.send('mini:state', payload)
  })
  ipcMain.on('mini:action', (_e, action) => {
    // mini 的播放控制转发给主窗 store
    if (action === 'restore') {
      if (win) { win.show(); win.focus() }
      return
    }
    send('mini:action', action)
  })
  ipcMain.handle('bg:pick-image', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: '选择背景图片（支持动图 GIF）',
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'avif'] }],
      properties: ['openFile']
    })
    if (r.canceled || !r.filePaths[0]) return null
    settings.background = { ...(settings.background || {}), mode: 'image', imagePath: r.filePaths[0] }
    saveSettings(DATA_DIR, settings)
    send('background:changed', settings.background)
    return settings.background
  })
  ipcMain.handle('bg:set', (_e, patch) => {
    settings.background = { ...(settings.background || {}), ...patch }
    if (patch.mode === 'gradient') settings.background.imagePath = settings.background.imagePath // 保留图片记忆
    saveSettings(DATA_DIR, settings)
    send('background:changed', settings.background)
    return settings.background
  })
  ipcMain.on('background:sync', (_e, payload) => {
    if (miniWin && !miniWin.isDestroyed()) miniWin.webContents.send('background:changed', payload)
  })

  // ---- 0.4.0 外观主题：同步到 mini / 歌词窗（壳层变量；歌词窗自定义歌词色不受影响） ----
  ipcMain.on('appearance:sync', (_e, payload) => {
    for (const w of [miniWin, lyricWin]) {
      if (w && !w.isDestroyed()) w.webContents.send('appearance:changed', payload)
    }
  })

  // ---- M6 顺序4：引擎C WASAPI 独占 ----
  ipcMain.handle('player:decode-c', (_e, payload) => engineC.decodeC(payload || {}))
  ipcMain.handle('player:preroll-c', (_e, payload) => engineC.prerollC(payload || {}))
  ipcMain.handle('player:c-devices', () => engineC.listDevices())
  ipcMain.handle('player:c-formats', (_e, deviceId) => engineC.listFormats(deviceId))
  ipcMain.handle('player:c-status', () => ({
    available: !!sidecarPath(),
    active: !!engineC.stream,
    stream: engineC.stream
  }))
  ipcMain.on('player:c-control', (_e, payload) => {
    const { action, value } = payload || {}
    if (action === 'pause') engineC.pause()
    else if (action === 'resume') engineC.resume()
    else if (action === 'seek') engineC.seek(Number(value) || 0)
    else if (action === 'volume') engineC.setVolume(Number(value))
    else if (action === 'stop') engineC.stop()
  })

  // ---- M6：ReplayGain 扫描 ----
  ipcMain.handle('rg:scan', (e, ids) => {
    const ff = ffmpegPath()
    if (!ff) return { ok: false, reason: 'no-ffmpeg' }
    rgScanCancel = false
    const job = scanReplayGain(db, ff, ids || null, (p) => {
      if (!e.sender.isDestroyed()) e.sender.send('rg:progress', p)
    }, () => rgScanCancel)
    void job.run().then(() => {
      if (!e.sender.isDestroyed()) e.sender.send('rg:done', job.getResult())
    })
    return { ok: true, total: (ids && ids.length) || null }
  })
  ipcMain.handle('rg:cancel', () => { rgScanCancel = true; return true })

  // ---- M6 顺序3：重复检测 / 统计报告 ----
  ipcMain.handle('dup:scan', () => scanDuplicates(db))
  ipcMain.handle('dup:resolve', (_e, keepId, removeIds, opts) => resolveDuplicates(db, keepId, removeIds, opts || {}))
  ipcMain.handle('stats:report', () => aggregateReport(db))

  // ---- 托盘 / 任务栏缩略图按钮 ----
  ipcMain.handle('app:set-tray', (_e, dataUrl) => { makeTray(dataUrl); return true })
  ipcMain.handle('app:set-thumbar', (_e, icons) => {
    if (!win || !win.setThumbarButtons) return false
    try {
      const mk = (d) => nativeImage.createFromDataURL(d)
      win.setThumbarButtons([
        { icon: mk(icons.prev), click: () => send('tray:action', 'prev') },
        { icon: mk(icons.playpause), click: () => send('tray:action', 'toggle') },
        { icon: mk(icons.next), click: () => send('tray:action', 'next') }
      ])
      return true
    } catch (err) {
      bootLog('thumbar: ' + err.message)
      return false
    }
  })
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  bootLog('datadir: ' + DATA_DIR + ' (' + DATA_INFO.reason + ')')
if (DATA_INFO.migrated) bootLog('datadir: 已从安装目录迁移到 %APPDATA%，旧库原样保留')
app.whenReady().then(() => {
    bootLog('whenReady: Electron 就绪，初始化数据库')
    // 用户数据每日自动备份（backup/ 目录，滚动保留 7 份）
    try {
      const br = backupOnce(DATA_DIR, join(DATA_DIR, '..', 'backup'))
      if (br.done) bootLog('backup: 自动备份 ' + br.files + ' 项 → ' + br.dest)
    } catch (err) {
      bootLog('backup: 失败 ' + (err && err.message))
    }
    db = openDb(join(DATA_DIR, 'library'))
    settings = loadSettings(DATA_DIR)
    // 上次退出时没跑完的转换任务：标记中断，避免 UI 一直显示「进行中」
    try {
      const n = db.prepare(
        "UPDATE jobs SET status='error', error='上次退出中断' WHERE kind='convert' AND status IN ('queued','running')"
      ).run().changes
      if (n) bootLog(`convert: ${n} 个中断任务已标记`)
    } catch {}
    registerIpc()
    createWindow()
    if (settings.scanOnStart && settings.folders.length) {
      void scanAllFolders()
    } else if (settings.folders.length) {
      startWatcher(db, liveFolders(), COVERS_DIR, (ev) => send('library:event', ev))
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    stopDecode()
    stopWatcher()
    engineC.shutdown()
    if (lyricWin && !lyricWin.isDestroyed()) lyricWin.destroy()
    if (miniWin && !miniWin.isDestroyed()) miniWin.destroy()
    app.quit()
  })
}
