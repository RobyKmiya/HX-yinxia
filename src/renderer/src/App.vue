<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useLibraryStore, SORT_LABELS } from './stores/library'
import { usePlayerStore, MODE_LABELS } from './stores/player'
import ConvertPanel from './ConvertPanel.vue'
import ClipPanel from './ClipPanel.vue'
import type { TrackRow } from './types'
import { THEMES, GRADIENTS, LIVE_BGS, DEFAULT_APPEARANCE, applyAppearance } from './theme'
import ContextMenu, { type MenuItem } from './components/ContextMenu.vue'
import CoverPicker from './components/CoverPicker.vue'
import { applyMotion, installMotionBridge } from './motion'

const store = useLibraryStore()
const player = usePlayerStore()
const searchInput = ref('')
const activeNav = ref('library')
// 0.5.0：右键菜单 / 封面选择器
const ctxMenu = ref<{ open: boolean; x: number; y: number; items: MenuItem[] }>({ open: false, x: 0, y: 0, items: [] })
const coverPicker = ref<{ open: boolean; track: TrackRow | null }>({ open: false, track: null })
const saveViewOpen = ref(false)
const newPlaylistName = ref('')
const renamingName = ref('')
const showRules = ref(false)
const rulesDraft = ref({ match: 'all', conditions: [] as { field: string; op: string; value: any }[] })

// ---- M3 歌词 ----
interface LyricLine { t: number; d?: number; text: string; words?: { t: number; d: number; w: string }[] }
const lyric = ref<{ kind: 'lrc' | 'word'; lines: LyricLine[]; offset: number; translation: { t: number; text: string }[]; source: string } | null>(null)
const lyricTab = ref<'queue' | 'lyric'>('queue')
const lyrPanelEl = ref<HTMLElement | null>(null)
const lyricWinState = ref({ open: false, locked: true })
const activeLyricIdx = computed(() => {
  if (!lyric.value?.lines.length) return -1
  const t = player.position * 1000 + (lyric.value.offset || 0)
  const ls = lyric.value.lines
  let idx = -1
  for (let i = 0; i < ls.length; i++) {
    if (ls[i].t <= t) idx = i
    else break
  }
  return idx
})
const lyricTrans = computed(() => {
  if (!lyric.value?.translation?.length || activeLyricIdx.value < 0) return ''
  const t = lyric.value.lines[activeLyricIdx.value]?.t
  const hit = lyric.value.translation.filter((x) => x.t <= t!).pop()
  return hit ? hit.text : ''
})
async function loadLyric() {
  if (!player.current) {
    lyric.value = null
    return
  }
  lyric.value = await window.yinxia.lyricGet(player.current.id)
}
function seekLyric(line: LyricLine) {
  const t = Math.max(0, (line.t - (lyric.value?.offset || 0)) / 1000 - 0.2)
  player.seekTo(t)
}
function lyricOffset(delta: number) {
  if (player.current) void window.yinxia.lyricSetOffset(player.current.id, delta).then(loadLyric)
}
function lyricRescanAll() {
  void window.yinxia.lyricRescan().then((r) => {
    store.message = `歌词自动配对完成：配对 ${r.paired} 首`
    void loadLyric()
  })
}
function toggleDesktopLyric() {
  if (lyricWinState.value.open) void window.yinxia.lyricWindowClose()
  else void window.yinxia.lyricWindowOpen()
}
function toggleLyricLock() {
  void window.yinxia.lyricWindowLock(!lyricWinState.value.locked)
}

// ---- M4 背景 / 0.4.0 外观主题 / Mini ----
const bg = ref({ mode: 'gradient', gradientId: 'g1', imagePath: '', liveId: 'aurora', blur: 0, dim: 0, opacity: 100 })
const miniState = ref({ open: false, folded: false })
const styleDraft = ref({
  fontFamily: '微软雅黑', fontSize: 34, bold: true,
  colorIdle: '#BFD9FF', color1: '#1E6FFF', color2: '#00B4FF',
  outlineWidth: 3, outlineColor: '#FFFFFF',
  shadowDepth: 4, bgMode: 'bar', bgOpacity: 25,
  lines: 2, bilingual: true, posY: 88
})
const mainBgCss = computed(() => {
  if (bg.value.mode === 'image' && bg.value.imagePath) {
    return `url('file:///${encodeURI(bg.value.imagePath.replace(/\\/g, '/')).replace(/#/g, '%23')}') center/cover`
  }
  // live 流动渐变由 .bg-live 的伪元素渲染，本体透明
  if (bg.value.mode === 'live') return 'transparent'
  return GRADIENTS[bg.value.gradientId] || GRADIENTS.g1
})
// ---- 0.4.3 歌单删除两段式：✕ 点一下原地变「确认?」，再点才删（2.6s 未确认自动还原） ----
const plArmId = ref<number | null>(null)
let plArmTimer: ReturnType<typeof setTimeout> | undefined
function armPlaylistDelete(id: number) {
  plArmId.value = id
  clearTimeout(plArmTimer)
  plArmTimer = setTimeout(() => { plArmId.value = null }, 2600)
}
async function delPlaylistArmed(id: number) {
  clearTimeout(plArmTimer)
  plArmId.value = null
  await store.deletePlaylistById(id)
}

// ---- 0.4.0 外观（主题色/玻璃/动效/亚克力） ----
const appearance = ref({ ...DEFAULT_APPEARANCE })
const themeOrder = Object.keys(THEMES)
async function appearanceSet(patch: Record<string, any>, origin?: { x: number; y: number }) {
  appearance.value = { ...appearance.value, ...patch }
  applyAppearance({ ...appearance.value }, origin)
  window.yinxia.appearanceSync({ ...appearance.value })
  const s = await window.yinxia.saveSettings({ appearance: { ...appearance.value } })
  ;(window as any).__yinxiaSettings = s
}
function themeClick(id: string, ev: MouseEvent) {
  const el = ev.currentTarget as HTMLElement
  const r = el.getBoundingClientRect()
  void appearanceSet(
    { themeId: id },
    { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  ).then(() => {
    // 背景为渐变模式时自动跟随主题签名渐变（图片/live 模式不打扰）
    if (bg.value.mode === 'gradient' && bg.value.gradientId !== THEMES[id]?.signature) {
      setBg({ gradientId: THEMES[id]?.signature || bg.value.gradientId })
    }
  })
}
// 系统偏好降档：用户显式选择优先
try {
  window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => {
    applyAppearance({ ...appearance.value })
  })
} catch { /* 旧内核无 addEventListener */ }

function pickBgImage() {
  void window.yinxia.bgPickImage().then((b) => {
    if (b) bg.value = { ...bg.value, ...b }
  })
}
function setBg(patch: Record<string, any>) {
  bg.value = { ...bg.value, ...patch }
  void window.yinxia.bgSet(patch)
}
let styleSaveTimer: ReturnType<typeof setTimeout> | undefined
function pushStyle() {
  clearTimeout(styleSaveTimer)
  styleSaveTimer = setTimeout(() => {
    void window.yinxia.lyricStyleSave({ ...styleDraft.value })
  }, 250)
}
function openMini() {
  if (miniState.value.open) void window.yinxia.miniWindowClose()
  else void window.yinxia.miniWindowOpen()
}

// ---- M6 EQ / ReplayGain ----
const eq = ref({ enabled: false, preset: '默认', bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] as number[] })
const rg = ref({ enabled: false, preampDb: 0 })
const rgProgress = ref<{ done: number; total: number; file: string } | null>(null)
const EQ_PRESETS: Record<string, number[]> = {
  默认: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  流行: [1, 2, 3, 1, -1, -1, 0, 1, 2, 2],
  摇滚: [3, 2, -1, -2, -1, 1, 2, 3, 3, 2],
  古典: [2, 1, 0, 0, 0, 0, -1, -1, 0, 2],
  爵士: [2, 1, 1, 0, 0, 0, 0, 1, 2, 2],
  人声: [-1, -2, -2, -1, 1, 2, 3, 2, 1, 0],
  低音增强: [5, 4, 2, 0, 0, 0, 0, 0, 1, 1],
  高音增强: [0, 0, 0, 0, 0, 1, 2, 3, 4, 4],
  电子: [3, 2, 0, -1, 0, 1, 1, 0, 2, 3]
}
// ---- M6 顺序4：音频输出（引擎C WASAPI 独占） ----
const out = ref({ engine: 'auto', device: 'default', dop: true, softVolume: true })
const cDevices = ref<{ id: string; name: string; default: boolean; active: boolean }[]>([])
const cStatus = ref<{ available: boolean; active: boolean; stream: any } | null>(null)
async function loadOutputPanel() {
  const s = (window as any).__yinxiaSettings
  if (s?.output) out.value = { ...out.value, ...s.output }
  try {
    cDevices.value = (await window.yinxia.cDevices()) || []
    cStatus.value = await window.yinxia.cStatus()
  } catch { cStatus.value = { available: false, active: false, stream: null } }
}
async function outSet(patch: Record<string, any>) {
  out.value = { ...out.value, ...patch }
  const s = await window.yinxia.saveSettings({ output: { ...out.value } })
  ;(window as any).__yinxiaSettings = s
  player.applyAudioSettings()
}
function cBadgeText(): string {
  const ci = player.cInfo
  if (!ci) return '引擎C·独占'
  const k = (ci.rate / 1000).toFixed(1).replace(/\.0$/, '')
  if (ci.dop) return `引擎C·DoP×${ci.multiplier ?? '?'}（${ci.rate}Hz/32bit）`
  return `引擎C·独占 ${k}k/${ci.bits || ci.container}bit`
}

async function syncSettingsToStores() {
  const s = await window.yinxia.getSettings()
  ;(window as any).__yinxiaSettings = s
  if (s.eq) eq.value = { ...s.eq }
  if (s.replayGain) rg.value = { ...s.replayGain }
  if (s.output) out.value = { ...out.value, ...s.output }
  player.applyAudioSettings()
  void loadOutputPanel()
}
async function eqSet(patch: Record<string, any>) {
  eq.value = { ...eq.value, ...patch }
  const s = await window.yinxia.saveSettings({ eq: { ...eq.value } })
  ;(window as any).__yinxiaSettings = s
  player.applyAudioSettings()
}
function eqPreset(name: string) {
  const bands = EQ_PRESETS[name] || EQ_PRESETS['默认']
  void eqSet({ preset: name, enabled: true, bands: [...bands] })
}
function bandInput(i: number, v: number) {
  const bands = [...eq.value.bands]
  bands[i] = v
  void eqSet({ bands, preset: '自定义', enabled: true })
}
async function rgSet(patch: Record<string, any>) {
  rg.value = { ...rg.value, ...patch }
  const s = await window.yinxia.saveSettings({ replayGain: { ...rg.value } })
  ;(window as any).__yinxiaSettings = s
  player.applyAudioSettings()
}
function rgScanAll() {
  rgProgress.value = { done: 0, total: 0, file: '' }
  void window.yinxia.rgScan(null)
}
function rgScanSelected() {
  if (!store.selected.length) return
  rgProgress.value = { done: 0, total: store.selected.length, file: '' }
  void window.yinxia.rgScan([...store.selected])
}

const nav = [
  { key: 'library', label: '曲库', icon: '♫' },
  { key: 'favorite', label: '收藏', icon: '♥' },
  { key: 'playlist', label: '歌单', icon: '≡' },
  { key: 'convert', label: '转换中心', icon: '⇄' },
  { key: 'clip', label: '剪辑工作台', icon: '✂' },
  { key: 'stats', label: '统计报告', icon: '📈' },
  { key: 'settings', label: '设置', icon: '⚙' }
]

// M6 顺序3：重复检测 + 统计报告
const dupGroups = ref<any[]>([])
const dupScanning = ref(false)
const report = ref<any>(null)
function dupScanAll() {
  dupScanning.value = true
  void window.yinxia.dupScan().then((g) => {
    dupGroups.value = g
    dupScanning.value = false
    store.message = g.length ? '发现 ' + g.length + ' 组疑似重复' : '未发现重复'
  })
}
function dupResolve(g: any) {
  const removeIds = g.rows.filter((r: any) => r.id !== g.keep).map((r: any) => r.id)
  if (!removeIds.length) return
  if (!confirm('保留最佳 1 首，合并评分/收藏/播放数并移除其余 ' + removeIds.length + ' 首？')) return
  void window.yinxia.dupResolve(g.keep, removeIds, {}).then(() => {
    dupGroups.value = dupGroups.value.filter((x) => x.gid !== g.gid)
    void store.load()
    store.message = '已合并保留最佳'
  })
}
function openStats() {
  store.context = 'stats'
  store.clearSelection()
  void window.yinxia.statsReport().then((r) => {
    report.value = r
  })
}

let searchTimer: ReturnType<typeof setTimeout> | undefined
function onSearch() {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => store.setSearch(searchInput.value), 250)
}
function switchNav(item: { key: string; label: string }) {
  activeNav.value = item.key
  if (item.key === 'library') {
    store.activeFolder = null
    store.backToLibrary()
  } else if (item.key === 'favorite') {
    store.context = 'favorites'
    store.favoriteOnly = true
    store.clearSelection()
    void store.load()
  } else if (item.key === 'playlist') {
    void store.togglePlaylistList()
    if (store.showPlaylistList) activeNav.value = 'playlist'
  } else if (item.key === 'convert') {
    // 不清空选择：转换中心要靠「曲库里选好的那几首」
    store.message = ''
  } else if (item.key === 'clip') {
    store.message = ''
  } else if (item.key === 'stats') {
    openStats()
  } else if (item.key === 'settings') {
    store.context = 'settings'
    store.clearSelection()
  } else {
    store.message = `「${item.label}」随里程碑推进上线（见设计方案 §8）`
  }
}

// ---- 排序 / 视图 ----
const sortEntries = computed(() => Object.entries(SORT_LABELS).map(([k, v]) => ({ k, v })))
// EQ/ReplayGain 正增益预算 → 引擎 preGain 自动预衰减量（与 engine.applyHeadroom 同口径）
const eqCompDb = computed(() => {
  const bands = eq.value.enabled ? eq.value.bands : []
  const rgOn = rg.value.enabled
  const rgTotal = rgOn ? (player.current?.replayGain ?? 0) + (rg.value.preampDb || 0) : 0
  const eqBoost = bands.length ? Math.max(0, ...bands.map((b) => b || 0)) : 0
  const need = Math.max(0, eqBoost, rgTotal > 0 ? rgTotal : 0)
  return need.toFixed(1)
})
function onViewSelect(e: Event) {
  const val = (e.target as HTMLSelectElement).value
  if (val.startsWith('view:')) {
    const v = store.views.find((x) => 'view:' + x.name === val)
    if (v) void store.applyView(v)
  } else {
    store.setSort(val)
  }
}
function viewSelectValue(): string {
  const v = store.views.find((x) => x.sort === store.sort && (x.filter?.favoriteOnly || false) === store.favoriteOnly && (x.filter?.minRating || 0) === store.minRating)
  return v ? 'view:' + v.name : store.sort
}
const filterLabel = computed(() => {
  if (store.favoriteOnly) return '仅收藏'
  if (store.minRating === 8) return '≥4星'
  if (store.minRating === 6) return '≥3星'
  return '全部'
})
function filterCycle() {
  if (!store.favoriteOnly && store.minRating === 0) store.setFilter({ minRating: 8 })
  else if (store.minRating === 8) store.setFilter({ minRating: 6 })
  else if (store.minRating === 6) store.setFilter({ favoriteOnly: true, minRating: 0 })
  else store.setFilter({ favoriteOnly: false, minRating: 0 })
}

// ---- 表格交互 ----
function rowSel(t: TrackRow, i: number, e: MouseEvent) {
  store.rowClick(t, i, e.ctrlKey || e.metaKey, e.shiftKey)
}
function rowPlay(t: TrackRow, i: number) {
  player.playTracks(store.rows, i)
}
function selectAllClick(e: Event) {
  if (store.selected.length === store.rows.length) store.clearSelection()
  else store.selectAll()
}
async function rowFav(t: TrackRow) {
  await store.favRow(t)
}
async function rowStar(t: TrackRow, e: MouseEvent) {
  // 左键循环全星 0→2→…→10→0；Ctrl+点击 = 半星（当前全星值-1）
  if (e.ctrlKey || e.metaKey) {
    const half = t.rating > 0 && t.rating % 2 === 0 ? t.rating - 1 : t.rating + 1
    await store.rateRow(t, half)
  } else {
    await store.rateRow(t, (t.rating + 2) % 12)
  }
}

// ---- 歌单 ----
async function addPlaylist() {
  const name = newPlaylistName.value.trim()
  if (!name) return
  await store.createPlaylistManual(name)
  newPlaylistName.value = ''
  store.message = `歌单「${name}」已创建（双击表格行前先勾选，再用批量条加入）`
}
async function renameActive() {
  const pl = store.currentPlaylist
  if (!pl || !renamingName.value.trim()) return
  await store.renamePlaylistById(pl.id, renamingName.value.trim())
  renamingName.value = ''
}
function applySmartRules() {
  const pl = store.currentPlaylist
  if (!pl) return
  void window.yinxia.setSmartRules(pl.id, rulesDraft.value).then(async () => {
    await store.loadPlaylists()
    await store.openPlaylist(pl.id)
    showRules.value = false
    store.message = '智能规则已应用'
  })
}
function addRule() {
  rulesDraft.value.conditions.push({ field: 'rating', op: 'gte', value: 4 })
}

// ---- 0.5.0 文件夹 / 封面 / 右键菜单 ----
async function refreshFolders() {
  await store.loadFolders()
}
function onCoverSize(e: Event) {
  store.setCoverSize(Number((e.target as HTMLInputElement).value))
}
function openCtx(e: MouseEvent, items: MenuItem[]) {
  ctxMenu.value = { open: true, x: e.clientX, y: e.clientY, items }
}
function closeCtx() {
  ctxMenu.value.open = false
}
function openCoverPicker(t: TrackRow) {
  coverPicker.value = { open: true, track: t }
}
function coverRowApplied(row: TrackRow) {
  store.applyCoverRow(row)
  coverPicker.value = { open: false, track: null }
}
function folderContextMenu(e: MouseEvent, f: { path: string; name: string; exists: boolean }) {
  openCtx(e, [
    { label: '只看这个文件夹', action: () => store.setFolder(f.path).then(() => (activeNav.value = 'library')) },
    { label: '在资源管理器里打开', disabled: !f.exists, action: () => store.openFolder(f.path) },
    { sep: true },
    { label: '只重扫这个文件夹', hint: '不动机器别的目录', action: () => store.rescanFolder(f.path) },
    { sep: true },
    { label: '从曲库移除（保留曲目）', action: () => store.removeFolder(f.path, false) },
    { label: '移除并清理曲目记录', hint: '不删磁盘文件', danger: true, action: () => store.removeFolder(f.path, true) }
  ])
}
function rowContextMenu(e: MouseEvent, t: TrackRow, i: number) {
  const multi = store.selected.length > 1 && store.selected.includes(t.id)
  openCtx(e, [
    {
      label: multi ? `播放选中的 ${store.selected.length} 首` : '播放',
      action: () => {
        if (multi) {
          player.playTracks(store.rows.filter((r) => store.selected.includes(r.id)), 0)
        } else rowPlay(t, i)
      }
    },
    {
      label: '加入播放队列',
      action: () => {
        const rows = multi ? store.rows.filter((r) => store.selected.includes(r.id)) : [t]
        player.queue = [...player.queue, ...rows]
        store.message = `已追加 ${rows.length} 首到播放队列`
      }
    },
    { label: t.favorite ? '取消红心' : '加红心', action: () => store.favRow(t) },
    { sep: true },
    { label: t.cover ? '换封面 / 搜网上封面' : '搜网上封面', hint: t.coverSource || '', action: () => openCoverPicker(t) },
    { label: '自动检索这一首', action: () => autoCoverOne(t) },
    { label: '清除封面', disabled: !t.cover, action: () => clearCoverOf(t) },
    { sep: true },
    { label: '打开所在文件夹', action: () => store.revealTrack(t) }
  ])
}
async function autoCoverOne(t: TrackRow) {
  store.message = `正在为「${t.title}」检索封面…`
  try {
    const r = await window.yinxia.coverAutoOne(t.id)
    if (r?.applied) {
      const row = await window.yinxia.getTrack(t.id)
      if (row) store.applyCoverRow(row)
      store.message = `已自动导入封面（匹配 ${r.score ?? '?'} 分）`
    } else {
      store.message = `没有足够可信的封面（最高 ${r?.candidates?.[0]?.score ?? 0} 分），已打开选择器让你挑`
      openCoverPicker(t)
    }
  } catch (e) {
    store.message = `检索失败：${String((e as Error)?.message || e).slice(0, 120)}`
  }
}
async function clearCoverOf(t: TrackRow) {
  const r = await window.yinxia.coverClear(t.id)
  if (r?.row) store.applyCoverRow(r.row)
}

const pct = computed(() => {
  const s = store.scanning
  if (!s || !s.total) return '4%'
  return Math.min(100, Math.round((s.done / s.total) * 100)) + '%'
})

const progressPct = computed(() => {
  if (!player.duration) return '0%'
  return Math.min(100, (player.position / player.duration) * 100) + '%'
})
function seekClick(e: MouseEvent) {
  if (!player.duration) return
  const el = e.currentTarget as HTMLElement
  const frac = (e.clientX - el.getBoundingClientRect().left) / el.getBoundingClientRect().width
  player.seekTo(Math.max(0, Math.min(1, frac)) * player.duration)
}
function onVolume(e: Event) {
  player.setVolume(Number((e.target as HTMLInputElement).value) / 100)
}
function modeCycle() {
  const order: Array<keyof typeof MODE_LABELS> = ['order', 'list', 'one', 'random', 'smart']
  const i = order.indexOf(player.mode)
  player.mode = order[(i + 1) % order.length]
}
function stars(r: number) {
  if (!r) return '—'
  const full = Math.floor(r / 2)
  const half = r % 2 ? '½' : ''
  return '★'.repeat(full) + half
}
function coverUrl(t: TrackRow): string {
  if (!t.cover) return ''
  return `file:///${encodeURI(t.cover.replace(/\\/g, '/')).replace(/#/g, '%23')}`
}
function fmtTime(sec: number | null) {
  if (sec == null || Number.isNaN(sec)) return '—'
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}
function fmtDate(iso: string) {
  if (!iso) return '—'
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function makeIcon(glyph: string, size = 64): string {
  const c = document.createElement('canvas')
  c.width = c.height = size
  const g = c.getContext('2d')!
  const grad = g.createLinearGradient(0, size, size, 0)
  grad.addColorStop(0, '#1E6FFF')
  grad.addColorStop(1, '#7FC4FF')
  g.fillStyle = grad
  g.beginPath()
  g.roundRect(0, 0, size, size, size * 0.24)
  g.fill()
  g.fillStyle = '#fff'
  g.font = `${size * 0.62}px "Segoe UI Symbol", sans-serif`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText(glyph, size / 2, size / 2 + size * 0.04)
  return c.toDataURL('image/png')
}

onMounted(() => {
  void store.load()
  void store.loadPlaylists()
  void store.loadViews()
  void store.loadFolders()
  installMotionBridge()
  window.yinxia.onCoverProgress((p) => {
    store.coverProgress = p
  })
  window.yinxia.onCoverDone(() => {
    store.coverProgress = null
    void store.reloadCurrent()
  })
  player.init()
  window.yinxia.onScanProgress((p) => {
    store.scanning = p
  })
  window.yinxia.onScanDone((r) => {
    store.scanning = null
    store.lastReport = r
    void store.load()
  })
  window.yinxia.onLyricWindowState((s) => {
    lyricWinState.value = s
  })
  window.yinxia.onLyricPaired((r) => {
    if (r.paired) void loadLyric()
  })
  window.yinxia.onMiniWindowState((s) => {
    miniState.value = s
  })
  window.yinxia.onMiniAction((a) => {
    if (a === 'toggle') void player.toggle()
    else if (a === 'next') void player.next()
    else if (a === 'prev') player.prev()
    else if (a === 'fav' && player.current) void store.favRow(player.current as TrackRow)
  })
  window.yinxia.onBackgroundChanged((b) => {
    bg.value = { ...bg.value, ...b }
  })
  window.yinxia.getSettings().then((s) => {
    if (s.background) bg.value = { ...bg.value, ...s.background }
    if (s.lyricStyle) styleDraft.value = { ...styleDraft.value, ...s.lyricStyle }
    ;(window as any).__yinxiaSettings = s
    if (s.eq) eq.value = { ...s.eq }
    if (s.replayGain) rg.value = { ...s.replayGain }
    if (s.appearance) {
      appearance.value = { ...DEFAULT_APPEARANCE, ...s.appearance }
      applyAppearance({ ...appearance.value })
      applyMotion((appearance.value as any).motion, (appearance.value as any).motionPack)
    }
    player.applyAudioSettings()
  })
  // 外观广播（mini/设置双入口）：主窗也跟随应用
  window.yinxia.onAppearanceChanged((a) => {
    appearance.value = { ...DEFAULT_APPEARANCE, ...(a || {}) }
    applyAppearance({ ...appearance.value })
  })
  void syncSettingsToStores()
  window.yinxia.onRgProgress((p) => {
    rgProgress.value = p
  })
  window.yinxia.onRgDone((r) => {
    rgProgress.value = null
    store.message = 'ReplayGain 扫描完成：成功 ' + r.done + ' · 失败 ' + r.failed + (r.cancelled ? '（已取消）' : '')
    void store.load()
  })
  window.yinxia.setTray(makeIcon('♪'))
  window.yinxia.setThumbar({
    prev: makeIcon('⏮', 32),
    playpause: makeIcon('▶', 32),
    next: makeIcon('⏭', 32)
  })
})

// 曲目变化 → 加载歌词
watch(() => player.current?.id, (id) => {
  if (id) void loadLyric()
})
// 背景变化 → 同步到 Mini 悬浮窗
watch(bg, (b) => {
  window.yinxia.backgroundSync({ ...b })
}, { deep: true })
// 当前行变化 → 面板居中滚动
watch(activeLyricIdx, (i) => {
  if (lyricTab.value !== 'lyric' || i < 0) return
  requestAnimationFrame(() => {
    lyrPanelEl.value?.querySelector('.lyr-row.on')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  })
})
</script>

<template>
  <div class="app-root">
    <div class="bg-layer" :class="{ 'bg-live': bg.mode === 'live' }" :data-live="bg.mode === 'live' ? (bg.liveId || 'aurora') : undefined" :style="{ background: mainBgCss }" />
    <div class="bg-dim" :style="{ opacity: (bg.dim || 0) / 100, backdropFilter: 'blur(' + (bg.blur || 0) + 'px)' }" />
  <div class="app">
    <aside class="sidebar">
      <div class="logo">
        <div class="logo-mark">♪</div>
        <div>
          <div class="logo-name">音匣</div>
          <div class="logo-sub">YinXia · 本地音乐匣</div>
        </div>
      </div>
      <nav class="nav">
        <button
          v-for="item in nav"
          :key="item.key"
          class="nav-item"
          :class="{ active: item.key === activeNav || (item.key === 'playlist' && store.context === 'playlist') }"
          @click="switchNav(item)"
        >
          <span class="nav-ico">{{ item.icon }}</span>{{ item.label }}
        </button>
      </nav>

      <!-- 0.5.0 本地文件夹（酷狗式：左栏直接管理音乐目录） -->
      <div class="fx-block mo-panel">
        <div class="fx-head">
          <span class="fx-title">本地文件夹</span>
          <button class="fx-add" title="添加音乐文件夹" @click="store.addFolder().then(refreshFolders)">＋</button>
        </div>
        <div v-if="!store.folders.length" class="fx-empty">还没有音乐文件夹，点 ＋ 添加</div>
        <div
          v-for="f in store.folders"
          :key="f.path"
          class="fx-item"
          :class="{ on: store.activeFolder === f.path, dead: !f.exists }"
          :title="f.path"
          @click="store.setFolder(f.path)"
          @contextmenu.prevent="folderContextMenu($event, f)"
        >
          <span class="fx-dot" />
          <span class="fx-name">{{ f.name }}</span>
          <span class="fx-count">{{ f.trackCount }}</span>
        </div>
      </div>

      <!-- 歌单列表 -->
      <div v-if="store.showPlaylistList" class="pl-list">
        <div
          v-for="p in store.playlists"
          :key="p.id"
          class="pl-item"
          :class="{ on: store.activePlaylistId === p.id }"
          @click="store.openPlaylist(p.id)"
        >
          <span class="pl-kind">{{ p.kind === 'smart' ? '智' : '歌' }}</span>
          <span class="pl-name">{{ p.name }}</span>
          <span class="pl-count">{{ p.count }}</span>
          <span v-if="plArmId === p.id" class="pl-del armed" @click.stop="delPlaylistArmed(p.id)">确认?</span>
          <span v-else class="pl-del" @click.stop="armPlaylistDelete(p.id)">✕</span>
        </div>
        <div class="pl-new">
          <input v-model="newPlaylistName" class="pl-new-input" placeholder="新歌单名…" @keyup.enter="addPlaylist" />
          <button class="mini-btn" @click="addPlaylist">＋</button>
        </div>
      </div>

      <div class="sidebar-foot">M2 · 曲库管家</div>
    </aside>

    <div class="main">
      <header class="topbar">
        <input
          v-model="searchInput"
          class="search"
          placeholder="搜索 歌名 / 艺人 / 专辑…"
          @input="onSearch"
        />
        <select class="sel" :value="viewSelectValue()" @change="onViewSelect">
          <optgroup label="排序方式">
            <option v-for="s in sortEntries" :key="s.k" :value="s.k">{{ s.v }}</option>
          </optgroup>
          <optgroup v-if="store.views.length" label="我的视图">
            <option v-for="v in store.views" :key="v.id" :value="'view:' + v.name">◇ {{ v.name }}</option>
          </optgroup>
        </select>
        <button class="btn ghost thin" @click="filterCycle">{{ filterLabel }}</button>
        <button class="btn ghost thin" @click="saveViewOpen = !saveViewOpen">存视图</button>
        <div class="seg-group" title="列表 / 封面墙">
          <button class="seg" :class="{ on: store.viewMode === 'list' }" @click="store.setViewMode('list')">列表</button>
          <button class="seg" :class="{ on: store.viewMode === 'grid' }" @click="store.setViewMode('grid')">封面墙</button>
        </div>
        <label class="coverzoom" title="封面 / 专辑图大小">
          <span>封面</span>
          <input type="range" min="28" max="140" :value="store.coverSize" @input="onCoverSize" />
        </label>
        <button class="btn ghost thin" :disabled="!!store.coverProgress" @click="store.batchCover()">
          {{ store.coverProgress ? `补封面 ${store.coverProgress.done}/${store.coverProgress.total || '…'}` : '自动补封面' }}
        </button>
        <button class="btn ghost thin" :disabled="!!store.scanning" @click="store.rescan().then(refreshFolders)">重扫</button>
        <button class="btn primary thin" :disabled="!!store.scanning" @click="store.addFolder()">＋ 一键导入</button>
      </header>

      <div v-if="saveViewOpen" class="saveview-row">
        <input v-model="store.saveViewName" class="search" placeholder="视图名称（排序 + 筛选组合）" />
        <button class="btn primary thin" @click="store.saveCurrentView(); saveViewOpen = false">保存</button>
        <span v-if="store.saveViewName" class="hint">将保存：{{ SORT_LABELS[store.sort] }} · {{ filterLabel }}</span>
      </div>

      <div v-if="store.scanning" class="scanbar">
        <span>扫描入库 {{ store.scanning.done }}/{{ store.scanning.total || '…' }}</span>
        <span class="scanbar-file">{{ store.scanning.file }}</span>
        <div class="scanbar-track"><div class="scanbar-fill" :style="{ width: pct }" /></div>
      </div>

      <div v-if="store.message" class="msgbar" @click="store.message = ''">{{ store.message }}（点击关闭）</div>

      <div
        v-if="store.lastReport && !store.scanning"
        class="report"
        @click="store.lastReport = null"
      >
        导入完成：新增 {{ store.lastReport.added }} · 更新 {{ store.lastReport.updated }} ·
        失败 {{ store.lastReport.failed }} · 失联 {{ store.lastReport.missing }}（点击关闭）
      </div>

      <div class="content-wrap">
        <section class="content" v-show="activeNav !== 'convert' && activeNav !== 'clip'">
          <!-- 设置视图（M4：背景 + 桌面歌词样式） -->
          <div v-if="store.context === 'settings'" class="settings-view">
            <div class="set-block">
              <div class="set-title">重复歌曲检测（按 标题+艺人+时长±2s 聚类）</div>
              <div class="slider-row">
                <button class="btn ghost thin" :disabled="dupScanning" @click="dupScanAll()">{{ dupScanning ? '扫描中…' : '扫描重复' }}</button>
                <span class="hint">发现重复后可一键「保留最佳并合并」：评分/收藏/播放数自动并入保留行</span>
              </div>
              <div v-for="g in dupGroups" :key="g.gid" class="dup-group">
                <div v-for="r in g.rows" :key="r.id" class="dup-row" :class="{ keep: r.id === g.keep }">
                  <span class="dup-keep-tag">{{ r.id === g.keep ? '保留' : '移除' }}</span>
                  <span class="dup-title">{{ r.title }}</span>
                  <span class="dup-meta">{{ r.path }} · {{ Math.round(r.duration) }}s · ★{{ r.rating / 2 }}</span>
                </div>
                <button class="btn primary thin" @click="dupResolve(g)">保留最佳并合并</button>
              </div>
            </div>
            <div class="set-block">
              <div class="set-title">主题外观（0.4.0）</div>
              <div class="theme-grid">
                <div
                  v-for="id in themeOrder"
                  :key="id"
                  class="theme-card"
                  :class="{ on: appearance.themeId === id }"
                  @click="themeClick(id, $event)"
                >
                  <div class="theme-swatch" :style="{ background: THEMES[id]?.vars.grad }" />
                  <div class="theme-name">{{ THEMES[id]?.name }}{{ THEMES[id]?.dark ? '·暗' : '' }}</div>
                </div>
              </div>
              <div class="slider-row">
                <label class="eq-toggle"><input type="checkbox" :checked="appearance.glass" @change="appearanceSet({ glass: ($event.target as HTMLInputElement).checked })" /> 半透明玻璃层</label>
                <span>动效</span>
                <select class="sel thin" :value="appearance.motion" @change="appearanceSet({ motion: ($event.target as HTMLSelectElement).value as any })">
                  <option value="full">完整（呼吸/均衡器/流动背景）</option>
                  <option value="reduced">简约（仅色彩过渡）</option>
                  <option value="off">关闭</option>
                </select>
                <label class="eq-toggle" title="Win11 亚克力：桌面透过窗口，重启生效"><input type="checkbox" :checked="appearance.acrylic" @change="appearanceSet({ acrylic: ($event.target as HTMLInputElement).checked })" /> 窗口亚克力（实验·重启生效）</label>
              </div>
              <div class="hint">主题影响界面色板与图标配色；壁纸（下方渐变/图片/流动背景）独立选择。切换主题时渐变壁纸会自动跟随主题签名色。</div>
            </div>
            <div class="set-block">
              <div class="set-title">背景</div>
              <div class="grad-row">
                <div
                  v-for="(l, id) in LIVE_BGS"
                  :key="id"
                  class="live-swatch"
                  :class="{ on: bg.mode === 'live' && bg.liveId === id }"
                  :style="{ background: l.swatch }"
                  :title="'流动渐变 · ' + l.name"
                  @click="setBg({ mode: 'live', liveId: id })"
                />
                <div
                  v-for="(css, id) in GRADIENTS"
                  :key="id"
                  class="grad-swatch"
                  :class="{ on: bg.mode === 'gradient' && bg.gradientId === id }"
                  :style="{ background: css }"
                  @click="setBg({ mode: 'gradient', gradientId: id })"
                />
                <button class="btn ghost thin" @click="pickBgImage()">自定义图片/动图…</button>
                <button class="btn ghost thin" @click="setBg({ mode: 'gradient', gradientId: 'g1' })">静态背景</button>
              </div>
              <div v-if="bg.mode === 'live'" class="hint">流动渐变运行中：{{ LIVE_BGS[bg.liveId]?.name }}（缓慢漂移动画，动效设为关闭时可静止）</div>
              <div v-if="bg.mode === 'image' && bg.imagePath" class="hint">当前图片：{{ bg.imagePath }}</div>
              <div class="slider-row">
                <span>模糊 {{ bg.blur }}px</span>
                <input type="range" min="0" max="24" :value="bg.blur" @input="setBg({ blur: Number(($event.target as HTMLInputElement).value) })" />
                <span>暗化 {{ bg.dim }}%</span>
                <input type="range" min="0" max="60" :value="bg.dim" @input="setBg({ dim: Number(($event.target as HTMLInputElement).value) })" />
                <span>不透明 {{ bg.opacity }}%</span>
                <input type="range" min="30" max="100" :value="bg.opacity" @input="setBg({ opacity: Number(($event.target as HTMLInputElement).value) })" />
              </div>
            </div>
            <div class="set-block">
              <div class="set-title">桌面歌词样式（实时预览，需开桌面歌词）</div>
              <div class="slider-row">
                <span>字号 {{ styleDraft.fontSize }}px</span>
                <input type="range" min="20" max="60" :value="styleDraft.fontSize" @input="styleDraft.fontSize = Number(($event.target as HTMLInputElement).value); pushStyle()" />
                <span>描边 {{ styleDraft.outlineWidth }}px</span>
                <input type="range" min="0" max="6" :value="styleDraft.outlineWidth" @input="styleDraft.outlineWidth = Number(($event.target as HTMLInputElement).value); pushStyle()" />
                <span>阴影 {{ styleDraft.shadowDepth }}px</span>
                <input type="range" min="0" max="10" :value="styleDraft.shadowDepth" @input="styleDraft.shadowDepth = Number(($event.target as HTMLInputElement).value); pushStyle()" />
              </div>
              <div class="slider-row">
                <span>高亮渐变</span>
                <input type="color" v-model="styleDraft.color1" @input="pushStyle()" />
                <input type="color" v-model="styleDraft.color2" @input="pushStyle()" />
                <span>未播放</span>
                <input type="color" v-model="styleDraft.colorIdle" @input="pushStyle()" />
                <span>底条</span>
                <input type="range" min="0" max="60" :value="styleDraft.bgOpacity" @input="styleDraft.bgOpacity = Number(($event.target as HTMLInputElement).value); pushStyle()" />
                <span>屏幕高度 {{ styleDraft.posY }}%</span>
                <input type="range" min="10" max="95" :value="styleDraft.posY" @input="styleDraft.posY = Number(($event.target as HTMLInputElement).value); pushStyle()" />
              </div>
            </div>
            <div class="set-block">
              <div class="set-title">均衡器（10 段，31Hz~16kHz）</div>
              <div class="slider-row">
                <label class="eq-toggle"><input type="checkbox" :checked="eq.enabled" @change="eqSet({ enabled: ($event.target as HTMLInputElement).checked })" /> 启用</label>
                <select class="sel thin" :value="eq.preset" @change="eqPreset(($event.target as HTMLSelectElement).value)">
                  <option v-for="(b, name) in EQ_PRESETS" :key="name" :value="name">{{ name }}</option>
                  <option v-if="eq.preset === '自定义'" value="自定义">自定义</option>
                </select>
                <button class="btn ghost thin" @click="eqPreset('默认')">重置</button>
              </div>
              <div class="hint" v-if="eq.enabled">抗削波：已按最大正增益自动预衰减 {{ eqCompDb }}dB（高潮/爆点不再硬削波失真）</div>
              <div class="eq-bands" :class="{ off: !eq.enabled }">
                <div v-for="(v, i) in eq.bands" :key="i" class="eq-band">
                  <span class="eq-val">{{ (v > 0 ? '+' : '') + v }}dB</span>
                  <input type="range" min="-12" max="12" step="1" :value="v" class="eq-slider"
                    :disabled="!eq.enabled"
                    @input="bandInput(i, Number(($event.target as HTMLInputElement).value))" />
                  <span class="eq-freq">{{ [31,62,125,250,500,'1k','2k','4k','8k','16k'][i] }}</span>
                </div>
              </div>
            </div>
            <div class="set-block">
              <div class="set-title">音频输出（WASAPI 独占 / 引擎C）</div>
              <div class="slider-row">
                <span>输出引擎</span>
                <select class="sel thin" :value="out.engine" @change="outSet({ engine: ($event.target as HTMLSelectElement).value })">
                  <option value="auto">自动（引擎A/B）</option>
                  <option value="C">WASAPI 独占（bit-perfect）</option>
                </select>
                <span>设备</span>
                <select class="sel thin" :value="out.device" @change="outSet({ device: ($event.target as HTMLSelectElement).value })">
                  <option value="default">默认输出设备</option>
                  <option v-for="d in cDevices" :key="d.id" :value="d.id">{{ d.name }}{{ d.default ? '（默认）' : '' }}</option>
                </select>
              </div>
              <div class="slider-row">
                <label class="eq-toggle"><input type="checkbox" :checked="out.dop" @change="outSet({ dop: ($event.target as HTMLInputElement).checked })" /> DSD 走 DoP（独占直出原生 DSD）</label>
                <label class="eq-toggle"><input type="checkbox" :checked="out.softVolume" @change="outSet({ softVolume: ($event.target as HTMLInputElement).checked })" /> 独占下软件音量</label>
              </div>
              <div class="slider-row">
                <span class="hint" v-if="cStatus && !cStatus.available">⚠️ 独占组件缺失（侧车未随包安装），回退引擎A/B</span>
                <span class="hint" v-else-if="player.engine === 'C' && player.cInfo">✔ 已独占：{{ cBadgeText() }}{{ out.dop ? '' : (out.softVolume ? ' · 软件音量' : ' · 直通（音量请在 DAC 上调）') }}；EQ 不生效（保持 bit-perfect）</span>
                <span class="hint" v-else>独占模式按曲采样率/位深原样直出 DAC；设备不支持的格式自动回退引擎A/B。设置在下一曲生效。</span>
              </div>
            </div>
            <div class="set-block">
              <div class="set-title">ReplayGain（响度均衡）</div>
              <div class="slider-row">
                <label class="eq-toggle"><input type="checkbox" :checked="rg.enabled" @change="rgSet({ enabled: ($event.target as HTMLInputElement).checked })" /> 启用（按曲目增益拉齐响度）</label>
                <span>预放大 {{ rg.preampDb }}dB</span>
                <input type="range" min="-12" max="12" step="0.5" :value="rg.preampDb" @input="rgSet({ preampDb: Number(($event.target as HTMLInputElement).value) })" />
              </div>
              <div class="slider-row">
                <button class="btn ghost thin" :disabled="!!rgProgress" @click="rgScanAll()">{{ rgProgress ? '扫描中…' : '扫描全库' }}</button>
                <span v-if="rgProgress" class="hint">{{ rgProgress.done }}/{{ rgProgress.total || '…' }} {{ rgProgress.file }}</span>
                <span v-else class="hint">目标 -18 LUFS；扫描后按曲目自动应用（切曲即生效）</span>
              </div>
            </div>
            <div class="set-block">
              <div class="set-title">窗口</div>
              <div class="slider-row">
                <button class="btn ghost thin" @click="openMini()">{{ miniState.open ? '关闭 Mini 悬浮窗' : '打开 Mini 悬浮窗' }}</button>
                <span class="hint">340×96 封面控制条 / 64×64 折叠圆环，可拖动、贴边吸附、双击封面回主窗</span>
              </div>
            </div>
          </div>

          <!-- 统计报告视图（M6 顺序3） -->
          <div v-if="store.context === 'stats'" class="settings-view stats-view">
            <div class="stat-cards">
              <div class="stat-card"><div class="stat-num">{{ report?.overview?.tracks }}</div><div class="stat-label">曲目</div></div>
              <div class="stat-card"><div class="stat-num">{{ report?.overview?.favorites }}</div><div class="stat-label">收藏</div></div>
              <div class="stat-card"><div class="stat-num">{{ report?.overview?.playTotal }}</div><div class="stat-label">总播放</div></div>
              <div class="stat-card"><div class="stat-num">{{ report?.overview?.playedHours }}h</div><div class="stat-label">累计收听</div></div>
              <div class="stat-card"><div class="stat-num">{{ report?.overview?.completedRate }}%</div><div class="stat-label">播完率</div></div>
              <div class="stat-card"><div class="stat-num">{{ report?.overview?.weekPlays }}</div><div class="stat-label">本周播放</div></div>
            </div>
            <div class="stat-grid">
              <div class="set-block">
                <div class="set-title">近 12 个月播放</div>
                <div class="month-bars">
                  <div v-for="m in report?.monthly" :key="m.ym" class="month-col" :title="m.ym + '：' + m.plays + ' 次'">
                    <div class="month-bar" :style="{ height: Math.min(100, (m.plays / Math.max(1, Math.max(...(report?.monthly || []).map((x) => x.plays)))) * 100 + '%') }" />
                    <span class="month-label">{{ m.ym.slice(5) }}</span>
                  </div>
                </div>
              </div>
              <div class="set-block">
                <div class="set-title">Top 10 曲目</div>
                <div v-for="(t, i) in report?.topTracks" :key="t.id" class="top-row">
                  <span class="top-i">{{ i + 1 }}</span>{{ t.title }} <span class="top-meta">{{ t.artist }} · {{ t.playCount }} 次</span>
                </div>
                <div v-if="!report?.topTracks?.length" class="hint">还没有播放记录——听几首再来</div>
              </div>
              <div class="set-block">
                <div class="set-title">常听艺人</div>
                <div v-for="a in report?.topArtists" :key="a.artist" class="top-row">
                  {{ a.artist }} <span class="top-meta">{{ a.tracks }} 首 · {{ a.plays }} 次</span>
                </div>
                <div v-if="!report?.topArtists?.length" class="hint">暂无数据</div>
              </div>
              <div class="set-block">
                <div class="set-title">评分分布</div>
                <div v-for="d in report?.ratingDist" :key="d.stars" class="top-row">{{ d.stars }} 星 <span class="top-meta">{{ d.n }} 首</span></div>
                <div v-if="!report?.ratingDist?.length" class="hint">暂无评分</div>
              </div>
            </div>
          </div>

          <!-- 歌单视图工具条 -->
          <div v-if="store.context === 'playlist' && store.currentPlaylist" class="pl-toolbar">
            <button class="btn ghost thin" @click="store.backToLibrary()">← 曲库</button>
            <span class="pl-title">{{ store.currentPlaylist.name }}</span>
            <span class="pl-kind-badge">{{ store.currentPlaylist.kind === 'smart' ? '智能' : '手动' }} · {{ store.playlistRows.length }} 首</span>
            <template v-if="store.currentPlaylist.kind === 'manual'">
              <button class="btn ghost thin" :disabled="store.selected.length !== 1" @click="store.moveSelectedInPlaylist(-1)">▲</button>
              <button class="btn ghost thin" :disabled="store.selected.length !== 1" @click="store.moveSelectedInPlaylist(1)">▼</button>
              <button class="btn ghost thin" :disabled="!store.selected.length" @click="store.removeSelectedFromPlaylist()">移出歌单</button>
              <button class="btn ghost thin" @click="store.importToActivePlaylist()">导入M3U8</button>
              <button class="btn ghost thin" @click="store.exportActivePlaylist(false)">导出M3U8</button>
              <button class="btn ghost thin" @click="store.exportActivePlaylist(true)">导出(含复制)</button>
              <input v-model="renamingName" class="rename-input" :placeholder="'改名：' + store.currentPlaylist.name" @keyup.enter="renameActive" />
            </template>
            <template v-else>
              <button class="btn ghost thin" @click="showRules = !showRules">规则</button>
              <button class="btn ghost thin" @click="store.exportActivePlaylist(false)">导出M3U8</button>
            </template>
          </div>

          <!-- 智能规则编辑器 -->
          <div v-if="showRules && store.currentPlaylist?.kind === 'smart'" class="rules-editor">
            <span>匹配：</span>
            <select class="sel thin" v-model="rulesDraft.match">
              <option value="all">全部条件</option>
              <option value="any">任一条件</option>
            </select>
            <div v-for="(c, ci) in rulesDraft.conditions" :key="ci" class="rule-row">
              <select class="sel thin" v-model="c.field">
                <option value="rating">评分</option>
                <option value="favorite">收藏</option>
                <option value="playCount">播放次数</option>
                <option value="format">格式</option>
                <option value="album">专辑</option>
                <option value="artist">艺人</option>
                <option value="addedDays">添加天数</option>
              </select>
              <select class="sel thin" v-model="c.op">
                <option value="gte">≥</option>
                <option value="lte">≤</option>
                <option value="eq">=</option>
                <option value="contains">含</option>
              </select>
              <input class="rule-value" v-model="c.value" placeholder="值" />
              <button class="mini-btn" @click="rulesDraft.conditions.splice(ci, 1)">✕</button>
            </div>
            <button class="btn ghost thin" @click="addRule">＋条件</button>
            <button class="btn primary thin" @click="applySmartRules">应用规则</button>
          </div>

          <div v-if="store.context !== 'settings' && !store.scanning && store.rows.length === 0 && !store.loading" class="empty">
            <div class="empty-art">♪</div>
            <div class="empty-title">{{ store.context === 'playlist' ? '歌单还是空的' : '曲库还是空的' }}</div>
            <div class="empty-sub">
              {{ store.context === 'playlist' ? '回到曲库，勾选曲目后用批量条「＋歌单」加入' : '点击右上角「一键导入」选择音乐文件夹，自动扫描入库' }}
            </div>
          </div>

          <div
            v-else-if="store.viewMode === 'grid' && store.context !== 'settings'"
            class="cover-grid"
            :style="{ '--cover-size': store.coverSize + 'px' }"
          >
            <div
              v-for="(t, i) in store.rows"
              :key="'g' + t.id"
              class="grid-card mo-row"
              :class="{ playing: player.current && player.current.id === t.id, missing: t.missing }"
              @click="rowSel(t, i, $event)"
              @dblclick="rowPlay(t, i)"
              @contextmenu.prevent="rowContextMenu($event, t, i)"
            >
              <div class="grid-cover">
                <img v-if="t.cover" :src="coverUrl(t)" loading="lazy" alt="" />
                <span v-else class="cover-fallback">♪</span>
              </div>
              <div class="grid-title">{{ t.title }}</div>
              <div class="grid-artist">{{ t.artist || '未知艺人' }}</div>
            </div>
          </div>

          <table v-else-if="store.context !== 'settings'" class="lib">
            <thead>
              <tr>
                <th class="c-check"><input type="checkbox" :checked="store.selected.length === store.rows.length && store.rows.length > 0" @click="selectAllClick" /></th>
                <th class="c-fav">♥</th>
                <th class="c-rate">★</th>
                <th class="c-cover">封面</th>
                <th class="sortable" :class="{ on: store.sort === 'title_asc' }" @click="store.setSort('title_asc')">标题</th>
                <th class="sortable" :class="{ on: store.sort === 'album_asc' }" @click="store.setSort('album_asc')">专辑</th>
                <th class="sortable" :class="{ on: store.sort === 'format_asc' }" @click="store.setSort('format_asc')">格式</th>
                <th class="sortable" :class="{ on: store.sort === 'duration_desc' }" @click="store.setSort('duration_desc')">时长</th>
                <th class="sortable" :class="{ on: store.sort === 'added_desc' }" @click="store.setSort('added_desc')">添加时间</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(t, i) in store.rows"
                :key="t.id"
                :class="{ missing: t.missing, playing: player.current && player.current.id === t.id, sel: store.selected.includes(t.id) }"
                @click="rowSel(t, i, $event)"
                @dblclick="rowPlay(t, i)"
                @contextmenu.prevent="rowContextMenu($event, t, i)"
              >
                <td class="c-check"><input type="checkbox" :checked="store.selected.includes(t.id)" @click.stop="rowSel(t, i, $event)" /></td>
                <td class="c-fav"><span class="fav" :class="{ on: !!t.favorite }" @click.stop="store.favRow(t)">♥</span></td>
                <td class="c-rate"><span class="rate" :title="'左键循环全星，Ctrl+点击=半星'" @click.stop="rowStar(t, $event)">{{ stars(t.rating) }}</span></td>
                <td class="c-cover">
                  <div class="cover-thumb" :style="{ width: store.coverSize + 'px', height: store.coverSize + 'px' }">
                    <img v-if="t.cover" :src="coverUrl(t)" loading="lazy" alt="" @error="($event.target as HTMLImageElement).style.display = 'none'" />
                    <span v-else class="cover-fallback">♪</span>
                  </div>
                </td>
                <td class="t-cell">
                  <div class="t-title">{{ t.title }}</div>
                  <div class="t-artist">{{ t.artist || '未知艺人' }}</div>
                </td>
                <td class="t-album">{{ t.album || '—' }}</td>
                <td>
                  <span class="fmt">{{ t.format?.toUpperCase() }}</span>
                  <span v-if="(t.sampleRate || 0) >= 88200" class="hires">Hi-Res</span>
                </td>
                <td>{{ fmtTime(t.duration) }}</td>
                <td>{{ fmtDate(t.addedAt) }}</td>
              </tr>
            </tbody>
          </table>
          <div v-if="store.rows.length" class="count">
            共 {{ store.rows.length }} 首 · 单击选中（Ctrl 多选 / Shift 范围）· 双击播放
          </div>
        </section>

        <!-- M5.1 转换中心 -->
        <section v-if="activeNav === 'convert'" class="content">
          <ConvertPanel />
        </section>

        <!-- M5.2 剪辑工作台 -->
        <section v-if="activeNav === 'clip'" class="content">
          <ClipPanel />
        </section>

        <!-- 右侧面板：队列 / 歌词 -->
        <aside v-if="player.queueOpen" class="queue-panel">
          <div class="panel-tabs">
            <button class="ptab" :class="{ on: lyricTab === 'queue' }" @click="lyricTab = 'queue'">队列</button>
            <button class="ptab" :class="{ on: lyricTab === 'lyric' }" @click="lyricTab = 'lyric'">歌词</button>
            <span class="ptab-spacer" />
            <button v-if="lyricTab === 'lyric'" class="mini-btn" title="±100ms 歌词偏移" @click="lyricOffset(100)">−0.1s</button>
            <button v-if="lyricTab === 'lyric'" class="mini-btn" @click="lyricOffset(-100)">+0.1s</button>
            <button v-if="lyricTab === 'lyric'" class="mini-btn" title="重新自动配对" @click="lyricRescanAll()">配</button>
          </div>

          <template v-if="lyricTab === 'queue'">
            <div class="queue-head">播放队列（{{ player.queue.length }}）</div>
            <div
              v-for="(t, qi) in player.queue"
              :key="t.id + '-' + qi"
              class="queue-item"
              :class="{ on: qi === player.index }"
              @click="player.jumpTo(qi)"
            >
              <span class="queue-title">{{ t.title }}</span>
              <span class="queue-artist">{{ t.artist || '—' }}</span>
            </div>
          </template>

          <template v-else>
            <div class="lyr-tools">
              <span class="lyr-src" v-if="lyric">来源：{{ lyric.source === 'paired' ? '自动配对' : lyric.source === 'paste' ? '手动' : lyric.source }} · {{ lyric.kind === 'word' ? '逐字' : '逐行' }}</span>
              <span class="lyr-src" v-else>本曲暂无歌词</span>
              <button class="mini-btn wide" :class="{ on: lyricWinState.open }" @click="toggleDesktopLyric()">桌面歌词 {{ lyricWinState.open ? '关' : '开' }}</button>
              <button v-if="lyricWinState.open" class="mini-btn wide" :class="{ on: !lyricWinState.locked }" @click="toggleLyricLock()">{{ lyricWinState.locked ? '锁定中' : '解锁拖动' }}</button>
            </div>
            <div class="lyr-panel" ref="lyrPanelEl" v-if="lyric && lyric.lines.length">
              <div
                v-for="(l, li) in lyric.lines"
                :key="li"
                class="lyr-row"
                :class="{ on: li === activeLyricIdx }"
                @click="seekLyric(l)"
              >
                <span class="lyr-row-text">{{ l.text }}</span>
                <span v-if="lyricTrans && li === activeLyricIdx && lyricTrans" class="lyr-row-tr">{{ lyricTrans }}</span>
              </div>
            </div>
            <div v-else class="lyr-empty">没有找到歌词（把同名 .lrc/.krc/.qrc 放进歌曲文件夹后点「配」）</div>
          </template>
        </aside>
      </div>

      <!-- 批量操作条 -->
      <div v-if="store.selected.length" class="batchbar">
        <span class="batch-count">已选 {{ store.selected.length }} 首</span>
        <button class="btn ghost thin" @click="store.batchFav(true)">♥ 收藏</button>
        <button class="btn ghost thin" @click="store.batchFav(false)">取消收藏</button>
        <select class="sel thin" @change="store.batchRate(Number(($event.target as HTMLSelectElement).value)); ($event.target as HTMLSelectElement).value = ''">
          <option value="" disabled selected>打星…</option>
          <option :value="2">★ 1</option>
          <option :value="4">★★ 2</option>
          <option :value="6">★★★ 3</option>
          <option :value="8">★★★★ 4</option>
          <option :value="10">★★★★★ 5</option>
          <option :value="0">清除评分</option>
        </select>
        <select class="sel thin" @change="store.batchAddTo(Number(($event.target as HTMLSelectElement).value)); ($event.target as HTMLSelectElement).value = ''">
          <option value="" disabled selected>＋歌单…</option>
          <option v-for="p in store.playlists.filter(x => x.kind === 'manual')" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <button class="btn ghost thin" @click="rgScanSelected()" :disabled="!!rgProgress">扫RG</button>
        <button class="btn ghost thin" :disabled="!!rgProgress" @click="rgScanSelected()">扫RG</button>
        <button class="btn ghost thin" @click="store.batchQueue()">＋播放队列</button>
        <button class="btn ghost thin" @click="store.batchRemove(false)">移出曲库</button>
        <button class="btn ghost thin" @click="store.clearSelection()">取消选择</button>
      </div>

      <footer class="playerbar" :class="{ playing: player.playing }">
        <div class="pb-cover">
          <img
            v-if="player.current && player.current.cover"
            :src="coverUrl(player.current as TrackRow)"
            alt=""
          />
          <template v-else>♪</template>
        </div>
        <div class="pb-meta">
          <div class="pb-title">{{ player.current ? player.current.title : '选择歌曲开始播放' }}</div>
          <div class="pb-sub">
            {{ player.current ? (player.current.artist || '未知艺人') : '双击曲库行开始' }}
            <span class="pb-engine">{{ player.engine === 'A' ? '引擎A·原生' : player.engine === 'B' ? '引擎B·FFmpeg' : cBadgeText() }}</span>
          </div>
        </div>
        <div class="pb-controls">
          <span class="pb-btn" @click="player.prev()">⏮</span>
          <span class="pb-play" @click="player.toggle()">{{ player.playing ? '⏸' : '▶' }}</span>
          <span class="pb-btn" @click="player.next()">⏭</span>
        </div>
        <div class="pb-progress">
          <span>{{ fmtTime(player.position) }}</span>
          <div class="pb-track" :class="{ seeking: player.seeking }" @click="seekClick"><div class="pb-fill" :style="{ width: progressPct }" /></div>
          <span>{{ fmtTime(player.duration) }}</span>
        </div>
        <div class="pb-extra">
          <span class="pb-mini-btn" :class="{ on: player.current?.favorite }" @click="player.current && store.favRow(player.current)">♥</span>
          <span class="pb-mini-btn" @click="modeCycle">{{ MODE_LABELS[player.mode] }}</span>
          <span class="pb-mini-btn" :class="{ on: lyricWinState.open }" @click="toggleDesktopLyric()">词</span>
          <span class="pb-mini-btn" :class="{ on: miniState.open }" @click="openMini()">浮</span>
          <span class="pb-mini-btn" :class="{ on: player.queueOpen }" @click="player.queueOpen = !player.queueOpen">队列</span>
          <input
            class="pb-volume"
            type="range"
            min="0"
            max="100"
            :value="Math.round(player.volume * 100)"
            @input="onVolume"
          />
        </div>
      </footer>
    </div>
  </div>

  <!-- 0.5.0：右键菜单 + 封面选择器（挂在根节点，避免被表格滚动裁切） -->
  <ContextMenu :open="ctxMenu.open" :x="ctxMenu.x" :y="ctxMenu.y" :items="ctxMenu.items" @close="closeCtx" />
  <CoverPicker :open="coverPicker.open" :track="coverPicker.track" @close="coverPicker = { open: false, track: null }" @applied="coverRowApplied" />
  </div>
</template>
