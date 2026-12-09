// 音匣 · 预加载桥（contextBridge，最小暴露面）
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('yinxia', {
  appInfo: () => ipcRenderer.invoke('app:info'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:set', patch),

  pickFolder: () => ipcRenderer.invoke('lib:pick-folder'),
  addFolder: (folder) => ipcRenderer.invoke('lib:add-folder', folder),
  rescan: () => ipcRenderer.invoke('lib:rescan'),
  listTracks: (query) => ipcRenderer.invoke('lib:list', query),
  rateTrack: (id, rating) => ipcRenderer.invoke('lib:rate', id, rating),
  favTrack: (id, fav) => ipcRenderer.invoke('lib:fav', id, fav),
  getTrack: (id) => ipcRenderer.invoke('lib:get', id),
  setDuration: (id, dur) => ipcRenderer.invoke('lib:duration', id, dur),

  // 播放统计
  playStart: (id) => ipcRenderer.invoke('stats:play-start', id),
  probeDuration: (path) => ipcRenderer.invoke('media:duration', path),
  playEnd: (id, playedMs, completed) => ipcRenderer.invoke('stats:play-end', id, playedMs, completed),

  // 引擎B 解码
  decode: (payload) => ipcRenderer.invoke('player:decode', payload),
  preroll: (payload) => ipcRenderer.invoke('player:preroll', payload),
  onGapless: (cb) => ipcRenderer.on('player:gapless', (_e, p) => cb(p)),
  stopDecode: () => ipcRenderer.send('player:stop-decode'),
  ack: (frames) => ipcRenderer.send('player:ack', frames),
  onPcm: (cb) => ipcRenderer.on('player:pcm', (_e, chunk) => cb(chunk)),
  onDecodeEnd: (cb) => ipcRenderer.on('player:decode-end', (_e, info) => cb(info)),

  // 引擎C：WASAPI 独占（M6 顺序4）
  decodeC: (payload) => ipcRenderer.invoke('player:decode-c', payload),
  prerollC: (payload) => ipcRenderer.invoke('player:preroll-c', payload),
  cControl: (payload) => ipcRenderer.send('player:c-control', payload),
  cDevices: () => ipcRenderer.invoke('player:c-devices'),
  cFormats: (deviceId) => ipcRenderer.invoke('player:c-formats', deviceId),
  cStatus: () => ipcRenderer.invoke('player:c-status'),
  onCPos: (cb) => ipcRenderer.on('player:c-pos', (_e, p) => cb(p)),
  onCEnded: (cb) => ipcRenderer.on('player:c-ended', (_e, p) => cb(p)),

  // 托盘 / 缩略图按钮
  setTray: (dataUrl) => ipcRenderer.invoke('app:set-tray', dataUrl),
  setThumbar: (icons) => ipcRenderer.invoke('app:set-thumbar', icons),
  onTrayAction: (cb) => ipcRenderer.on('tray:action', (_e, action) => cb(action)),

  // M2：视图 / 歌单 / 批量 / M3U8 / 统计（数组一律转纯数组，避免 Proxy 不可克隆）
  listViews: () => ipcRenderer.invoke('views:list'),
  saveView: (v) => ipcRenderer.invoke('views:save', v),
  deleteView: (name) => ipcRenderer.invoke('views:delete', name),
  listPlaylists: () => ipcRenderer.invoke('pl:list'),
  createPlaylist: (name, kind, rules) => ipcRenderer.invoke('pl:create', name, kind, rules),
  renamePlaylist: (id, name) => ipcRenderer.invoke('pl:rename', id, name),
  deletePlaylist: (id) => ipcRenderer.invoke('pl:delete', id),
  playlistTracks: (id) => ipcRenderer.invoke('pl:tracks', id),
  addToPlaylist: (id, ids) => ipcRenderer.invoke('pl:add', id, Array.from(ids)),
  removeFromPlaylist: (id, ids) => ipcRenderer.invoke('pl:remove', id, Array.from(ids)),
  moveInPlaylist: (id, trackId, dir) => ipcRenderer.invoke('pl:move', id, trackId, dir),
  setSmartRules: (id, rules) => ipcRenderer.invoke('pl:smart', id, JSON.parse(JSON.stringify(rules ?? null))),
  batchFav: (ids, fav) => ipcRenderer.invoke('batch:fav', Array.from(ids), fav),
  batchRate: (ids, rating) => ipcRenderer.invoke('batch:rate', Array.from(ids), rating),
  batchRemove: (ids, opts) => ipcRenderer.invoke('batch:remove', Array.from(ids), opts),
  statsSummary: () => ipcRenderer.invoke('stats:summary'),
  exportM3U: (playlistId) => ipcRenderer.invoke('m3u:export', playlistId),
  exportM3UCopy: (playlistId) => ipcRenderer.invoke('m3u:export-copy', playlistId),
  importM3U: (playlistId) => ipcRenderer.invoke('m3u:import', playlistId),

  // M3：歌词
  lyricGet: (trackId) => ipcRenderer.invoke('lyric:get', trackId),
  lyricSetOffset: (trackId, deltaMs) => ipcRenderer.invoke('lyric:set-offset', trackId, deltaMs),
  lyricSaveManual: (trackId, content) => ipcRenderer.invoke('lyric:save-manual', trackId, content),
  lyricRescan: () => ipcRenderer.invoke('lyric:rescan'),
  lyricWindowOpen: () => ipcRenderer.invoke('lyric:window-open'),
  lyricWindowClose: () => ipcRenderer.invoke('lyric:window-close'),
  lyricWindowLock: (locked) => ipcRenderer.invoke('lyric:window-lock', locked),
  lyricStyleSave: (style) => ipcRenderer.invoke('lyric:style-save', style),
  sendLyricSync: (payload) => ipcRenderer.send('lyric:sync', payload),
  sendLyricTrack: (payload) => ipcRenderer.send('lyric:track', payload),
  onLyricSync: (cb) => ipcRenderer.on('lyric:sync', (_e, p) => cb(p)),
  onLyricTrack: (cb) => ipcRenderer.on('lyric:track', (_e, p) => cb(p)),
  onLyricStyle: (cb) => ipcRenderer.on('lyric:style', (_e, s) => cb(s)),
  onLyricWindowState: (cb) => ipcRenderer.on('lyric:window-state', (_e, s) => cb(s)),
  onLyricPaired: (cb) => ipcRenderer.on('lyric:paired', (_e, r) => cb(r)),

  // M6：ReplayGain
  rgScan: (ids) => ipcRenderer.invoke('rg:scan', ids),
  rgCancel: () => ipcRenderer.invoke('rg:cancel'),
  onRgProgress: (cb) => ipcRenderer.on('rg:progress', (_e, p) => cb(p)),
  onRgDone: (cb) => ipcRenderer.on('rg:done', (_e, r) => cb(r)),

  // M6 顺序3：重复检测 / 统计报告
  dupScan: () => ipcRenderer.invoke('dup:scan'),
  dupResolve: (keepId, removeIds, opts) => ipcRenderer.invoke('dup:resolve', keepId, removeIds, opts),
  statsReport: () => ipcRenderer.invoke('stats:report'),

  // M4：Mini 悬浮窗 / 背景
  miniWindowOpen: () => ipcRenderer.invoke('mini:window-open'),
  sendMiniAction: (action) => ipcRenderer.send('mini:action', action),
  restoreMain: () => ipcRenderer.send('mini:action', 'restore'),
  miniWindowClose: () => ipcRenderer.invoke('mini:window-close'),
  miniSetFolded: (folded) => ipcRenderer.invoke('mini:set-folded', folded),
  miniDragStart: () => ipcRenderer.invoke('mini:drag-start'),
  miniMove: (dx, dy) => ipcRenderer.invoke('mini:move', dx, dy),
  miniDragEnd: () => ipcRenderer.invoke('mini:drag-end'),
  miniMenu: (pos) => ipcRenderer.invoke('mini:menu', pos),
  sendMiniState: (payload) => ipcRenderer.send('mini:state', payload),
  onMiniState: (cb) => ipcRenderer.on('mini:state', (_e, p) => cb(p)),
  onMiniFolded: (cb) => ipcRenderer.on('mini:folded', (_e, f) => cb(f)),
  onMiniAction: (cb) => ipcRenderer.on('mini:action', (_e, a) => cb(a)),
  onMiniWindowState: (cb) => ipcRenderer.on('mini:window-state', (_e, s) => cb(s)),
  bgPickImage: () => ipcRenderer.invoke('bg:pick-image'),
  bgSet: (patch) => ipcRenderer.invoke('bg:set', patch),
  onBackgroundChanged: (cb) => ipcRenderer.on('background:changed', (_e, b) => cb(b)),
  backgroundSync: (payload) => ipcRenderer.send('background:sync', payload),

  // 0.4.0 外观主题
  appearanceSync: (payload) => ipcRenderer.send('appearance:sync', payload),
  onAppearanceChanged: (cb) => ipcRenderer.on('appearance:changed', (_e, a) => cb(a)),

  // M5：转换中心
  convertFormats: () => ipcRenderer.invoke('convert:formats'),
  convertStart: (ids, opts) => ipcRenderer.invoke('convert:start', { ids, opts }),
  convertQueue: () => ipcRenderer.invoke('convert:queue'),
  convertCancel: (jobId) => ipcRenderer.invoke('convert:cancel', jobId),
  convertPickDir: () => ipcRenderer.invoke('convert:pick-dir'),
  convertClearFinished: () => ipcRenderer.invoke('convert:clear-finished'),
  onConvertProgress: (cb) => ipcRenderer.on('convert:progress', (_e, job) => cb(job)),

  // M5.2 剪辑：波形
  wavePeaks: (payload) => ipcRenderer.invoke('wave:peaks', payload),
  onWaveProgress: (cb) => ipcRenderer.on('wave:progress', (_e, p) => cb(p)),
  clipPreview: (payload) => ipcRenderer.invoke('clip:preview', payload),
  clipExport: (payload) => ipcRenderer.invoke('clip:export', payload),
  clipTimelineExport: (payload) => ipcRenderer.invoke('clip:timeline-export', payload),
  clipProjectSave: (payload) => ipcRenderer.invoke('clip:project-save', payload),
  clipProjectList: () => ipcRenderer.invoke('clip:project-list'),
  clipProjectLoad: (id) => ipcRenderer.invoke('clip:project-load', id),
  clipProjectDelete: (id) => ipcRenderer.invoke('clip:project-delete', id),
  clipProjectExport: (payload) => ipcRenderer.invoke('clip:project-export', payload),
  clipProjectImport: (payload) => ipcRenderer.invoke('clip:project-import', payload),
  onClipProgress: (cb) => ipcRenderer.on('clip:progress', (_e, p) => cb(p)),

  // 0.5.0：本地文件夹管理
  listFolders: () => ipcRenderer.invoke('lib:folders'),
  folderTree: (root) => ipcRenderer.invoke('lib:folder-tree', root),
  rescanFolder: (root) => ipcRenderer.invoke('lib:folder-rescan', root),
  removeFolder: (root, opts) => ipcRenderer.invoke('lib:folder-remove', root, opts),
  openFolder: (root) => ipcRenderer.invoke('lib:folder-open', root),
  revealPath: (p) => ipcRenderer.invoke('lib:reveal', p),

  // 0.5.0：封面检索 / 导入 / 人工修正
  coverSearch: (track) => ipcRenderer.invoke('cover:search', track),
  coverApply: (payload) => ipcRenderer.invoke('cover:apply', payload),
  coverUpload: (trackId) => ipcRenderer.invoke('cover:upload', trackId),
  coverClear: (trackId) => ipcRenderer.invoke('cover:clear', trackId),
  coverAutoOne: (trackId) => ipcRenderer.invoke('cover:auto-one', trackId),
  coverBatch: (opts) => ipcRenderer.invoke('cover:batch', opts),
  coverCancel: () => ipcRenderer.invoke('cover:cancel'),
  onCoverProgress: (cb) => ipcRenderer.on('cover:progress', (_e, p) => cb(p)),
  onCoverDone: (cb) => ipcRenderer.on('cover:done', (_e, r) => cb(r)),

  onScanProgress: (cb) => ipcRenderer.on('scan:progress', (_e, p) => cb(p)),
  onScanDone: (cb) => ipcRenderer.on('scan:done', (_e, r) => cb(r)),
  onLibraryEvent: (cb) => ipcRenderer.on('library:event', (_e, ev) => cb(ev))
})
