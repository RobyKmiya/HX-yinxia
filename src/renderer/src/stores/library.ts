import { defineStore } from 'pinia'
import type { FolderRoot, ScanReport, TrackRow } from './types'
import { usePlayerStore } from './player'

type SortKey = string

export const SORT_LABELS: Record<SortKey, string> = {
  added_desc: '最近添加',
  added_asc: '最早添加',
  title_asc: '标题 A→Z',
  title_desc: '标题 Z→A',
  artist_asc: '艺人',
  album_asc: '专辑',
  duration_desc: '时长从长到短',
  play_count_desc: '最常播放',
  rating_desc: '高分优先',
  rating_asc: '低分优先',
  format_asc: '格式分组',
  hifi_desc: 'Hi-Res 优先',
  favorite_first: '收藏优先',
  aff_desc: '最懂我（好感度）'
}

export type Context = 'library' | 'favorites' | 'playlist' | 'settings' | 'stats'

interface LibraryState {
  tracks: TrackRow[]
  playlistRows: TrackRow[]
  total: number
  search: string
  sort: string
  favoriteOnly: boolean
  minRating: number
  loading: boolean
  scanning: { total: number; done: number; file: string } | null
  lastReport: ScanReport | null
  message: string
  // 多选
  selected: number[]
  lastClickIndex: number
  // 上下文
  context: Context
  activePlaylistId: number | null
  playlists: { id: number; name: string; kind: 'manual' | 'smart'; count: number }[]
  views: { id: number; name: string; sort: string; filter: any }[]
  showPlaylistList: boolean
  saveViewName: string
  // 0.5.0 文件夹管理 / 封面尺寸
  folders: FolderRoot[]
  activeFolder: string | null
  viewMode: 'list' | 'grid'
  coverSize: number
  coverProgress: { total: number; done: number; applied: number; skipped: number; current: string } | null
}

export const useLibraryStore = defineStore('library', {
  state: (): LibraryState => ({
    tracks: [],
    playlistRows: [],
    total: 0,
    search: '',
    sort: 'added_desc',
    favoriteOnly: false,
    minRating: 0,
    loading: false,
    scanning: null,
    lastReport: null,
    message: '',
    selected: [],
    lastClickIndex: -1,
    context: 'library',
    activePlaylistId: null,
    playlists: [],
    views: [],
    showPlaylistList: false,
    saveViewName: '',
    folders: [],
    activeFolder: null,
    viewMode: (localStorage.getItem('yx.viewMode') as 'list' | 'grid') || 'list',
    coverSize: Number(localStorage.getItem('yx.coverSize')) || 46,
    coverProgress: null
  }),
  getters: {
    // 当前表格内容（曲库/收藏=tracks；歌单=playlistRows）
    rows(state): TrackRow[] {
      return state.context === 'playlist' ? state.playlistRows : state.tracks
    },
    currentPlaylist(state) {
      return state.playlists.find((p) => p.id === state.activePlaylistId) || null
    },
    selectedRows(state): TrackRow[] {
      return this.rows.filter((r) => state.selected.includes(r.id))
    }
  },
  actions: {
    async load() {
      this.loading = true
      try {
        const res = await window.yinxia.listTracks({
          search: this.search || undefined,
          sort: this.sort,
          limit: 2000,
          favoriteOnly: this.favoriteOnly || undefined,
          minRating: this.minRating > 0 ? this.minRating : undefined,
          folder: this.activeFolder || undefined
        } as any)
        this.tracks = res.rows
        this.total = res.total
      } finally {
        this.loading = false
      }
    },
    async loadPlaylists() {
      this.playlists = await window.yinxia.listPlaylists()
    },
    async loadViews() {
      this.views = await window.yinxia.listViews()
    },
    setSearch(s: string) {
      this.search = s
      void this.load()
    },
    async addFolder() {
      const folder = await window.yinxia.pickFolder()
      if (!folder) return
      this.message = ''
      this.scanning = { total: 0, done: 0, file: '' }
      // 0.4.2：失败要露出来（旧版 handler reject 会卡死空进度条、{error} 返回被无视）
      try {
        const r = await window.yinxia.addFolder(folder)
        if (r && r.error) {
          this.message = r.error === 'not-exists' ? `导入失败：目录不存在（${r.folder || folder}）` : `导入失败：${r.error}${r.message ? ' — ' + r.message : ''}`
        }
      } catch (e) {
        this.message = `导入失败：${String((e as Error)?.message || e).slice(0, 120)}`
      } finally {
        this.scanning = false
      }
    },
    async rescan() {
      this.message = ''
      this.scanning = { total: 0, done: 0, file: '' }
      try {
        await window.yinxia.rescan()
      } catch (e) {
        this.message = `重扫失败：${String((e as Error)?.message || e).slice(0, 120)}`
      } finally {
        this.scanning = false
      }
    },
    setSort(k: string) {
      this.sort = k
      this.context = this.context === 'playlist' ? 'library' : this.context
      void this.load()
    },
    setFilter(patch: { favoriteOnly?: boolean; minRating?: number }) {
      if (patch.favoriteOnly !== undefined) this.favoriteOnly = patch.favoriteOnly
      if (patch.minRating !== undefined) this.minRating = patch.minRating
      void this.load()
    },
    async applyView(v: { name: string; sort: string; filter: any }) {
      this.sort = v.sort || 'added_desc'
      this.favoriteOnly = !!v.filter?.favoriteOnly
      this.minRating = v.filter?.minRating || 0
      this.context = 'library'
      await this.load()
    },
    async saveCurrentView() {
      const name = this.saveViewName.trim()
      if (!name) return
      await window.yinxia.saveView({
        name,
        sort: this.sort,
        filter: { favoriteOnly: this.favoriteOnly, minRating: this.minRating }
      })
      this.saveViewName = ''
      await this.loadViews()
      this.message = `视图「${name}」已保存`
    },
    async removeView(name: string) {
      await window.yinxia.deleteView(name)
      await this.loadViews()
    },

    // ---- 多选 ----
    rowClick(row: TrackRow, i: number, ctrl: boolean, shift: boolean) {
      if (ctrl) {
        this.selected = this.selected.includes(row.id)
          ? this.selected.filter((id) => id !== row.id)
          : [...this.selected, row.id]
        this.lastClickIndex = i
      } else if (shift && this.lastClickIndex >= 0) {
        const [a, b] = [this.lastClickIndex, i].sort((x, y) => x - y)
        const range = this.rows.slice(a, b + 1).map((r) => r.id)
        this.selected = Array.from(new Set([...this.selected, ...range]))
      } else {
        this.selected = [row.id]
        this.lastClickIndex = i
      }
    },
    selectAll() {
      this.selected = this.rows.map((r) => r.id)
    },
    clearSelection() {
      this.selected = []
      this.lastClickIndex = -1
    },

    // ---- 批量 ----
    async batchFav(fav: boolean) {
      if (!this.selected.length) return
      await window.yinxia.batchFav([...this.selected], fav) // 纯数组过 contextBridge
      await this.reloadCurrent()
      this.message = `已${fav ? '收藏' : '取消收藏'} ${this.selected.length} 首`
    },
    async batchRate(rating: number) {
      if (!this.selected.length) return
      await window.yinxia.batchRate([...this.selected], rating)
      await this.reloadCurrent()
      this.message = `已为 ${this.selected.length} 首打 ${rating / 2} 星`
    },
    async batchAddTo(playlistId: number) {
      if (!this.selected.length) return
      const ok = await window.yinxia.addToPlaylist(playlistId, [...this.selected])
      await this.loadPlaylists()
      this.message = ok ? `已加入歌单（${this.selected.length} 首）` : '智能歌单不接受手动添加'
    },
    async batchQueue() {
      if (!this.selected.length) return
      const player = usePlayerStore()
      const rows = this.selectedRows
      player.queue = [...player.queue, ...rows]
      if (!player.current) {
        player.index = player.queue.length - rows.length
        void player.startCurrent(0)
      }
      this.message = `已追加 ${rows.length} 首到播放队列`
    },
    async batchRemove(deleteFiles: boolean) {
      if (!this.selected.length) return
      const n = this.selected.length
      if (!confirm(`移出 ${n} 首曲目？${deleteFiles ? '同时删除源文件！' : '仅移出曲库记录。'}`)) return
      const r = await window.yinxia.batchRemove([...this.selected], { deleteFiles })
      await this.reloadCurrent()
      this.clearSelection()
      this.message = `已移出 ${r.removed} 首` + (r.filesDeleted ? `，删除文件 ${r.filesDeleted} 个` : '')
    },
    async reloadCurrent() {
      if (this.context === 'playlist' && this.activePlaylistId) {
        this.playlistRows = await window.yinxia.playlistTracks(this.activePlaylistId)
        await this.loadPlaylists()
      } else {
        await this.load()
      }
    },

    // ---- 歌单 ----
    async togglePlaylistList() {
      this.showPlaylistList = !this.showPlaylistList
      if (this.showPlaylistList) await this.loadPlaylists()
    },
    async createPlaylistSmart(name: string, rules: any) {
      await window.yinxia.createPlaylist(name, 'smart', rules)
      await this.loadPlaylists()
    },
    async createPlaylistManual(name: string) {
      await window.yinxia.createPlaylist(name, 'manual')
      await this.loadPlaylists()
    },
    async renamePlaylistById(id: number, name: string) {
      await window.yinxia.renamePlaylist(id, name)
      await this.loadPlaylists()
    },
    async deletePlaylistById(id: number) {
      // 0.4.3：确认改在 ✕ 原地两段式完成（第一下 armed、第二下才删），不再弹对话框
      await window.yinxia.deletePlaylist(id)
      if (this.activePlaylistId === id) {
        this.context = 'library'
        this.activePlaylistId = null
        await this.load()
      }
      await this.loadPlaylists()
    },
    async openPlaylist(id: number) {
      this.context = 'playlist'
      this.activePlaylistId = id
      this.playlistRows = await window.yinxia.playlistTracks(id)
      this.clearSelection()
    },
    backToLibrary() {
      this.context = 'library'
      this.activePlaylistId = null
      this.clearSelection()
      void this.load()
    },
    async moveSelectedInPlaylist(dir: 1 | -1) {
      if (this.context !== 'playlist' || !this.activePlaylistId || this.selected.length !== 1) return
      await window.yinxia.moveInPlaylist(this.activePlaylistId, this.selected[0], dir)
      this.playlistRows = await window.yinxia.playlistTracks(this.activePlaylistId)
    },
    async removeSelectedFromPlaylist() {
      if (this.context !== 'playlist' || !this.activePlaylistId || !this.selected.length) return
      await window.yinxia.removeFromPlaylist(this.activePlaylistId, this.selected)
      this.playlistRows = await window.yinxia.playlistTracks(this.activePlaylistId)
      await this.loadPlaylists()
      this.clearSelection()
    },
    async importToActivePlaylist() {
      if (!this.activePlaylistId) return
      const r = await window.yinxia.importM3U(this.activePlaylistId)
      if (r) {
        this.playlistRows = await window.yinxia.playlistTracks(this.activePlaylistId)
        await this.loadPlaylists()
        this.message = `M3U8 导入：匹配 ${r.matched}，未在库 ${r.missingPaths.length}`
      }
    },
    async exportActivePlaylist(copy: boolean) {
      if (!this.activePlaylistId) return
      const r = copy ? await window.yinxia.exportM3UCopy(this.activePlaylistId) : await window.yinxia.exportM3U(this.activePlaylistId)
      if (r) this.message = copy ? `已导出到 ${r.dir}（复制 ${r.copied} 个文件）` : `已导出 ${r.written} 首到 ${r.path}`
    },
    async favRow(t: TrackRow) {
      const row = await window.yinxia.favTrack(t.id, !t.favorite)
      this.replaceRow(row)
    },
    async rateRow(t: TrackRow, rating: number) {
      const row = await window.yinxia.rateTrack(t.id, rating)
      this.replaceRow(row)
    },
    replaceRow(row: TrackRow) {
      if (!row) return
      const i = this.tracks.findIndex((x) => x.id === row.id)
      if (i >= 0) this.tracks[i] = row
      const j = this.playlistRows.findIndex((x) => x.id === row.id)
      if (j >= 0) this.playlistRows[j] = row
      const player = usePlayerStore()
      if (player.current && player.current.id === row.id) player.current = row
    },

    // ---- 0.5.0 文件夹管理 ----
    async loadFolders() {
      this.folders = await window.yinxia.listFolders()
    },
    async setFolder(path: string | null) {
      this.activeFolder = path
      this.context = 'library'
      this.activePlaylistId = null
      this.clearSelection()
      await this.load()
    },
    setViewMode(mode: 'list' | 'grid') {
      this.viewMode = mode
      localStorage.setItem('yx.viewMode', mode)
    },
    setCoverSize(px: number) {
      this.coverSize = Math.max(28, Math.min(160, Math.round(px)))
      localStorage.setItem('yx.coverSize', String(this.coverSize))
    },
    async rescanFolder(root: string) {
      this.message = ''
      this.scanning = { total: 0, done: 0, file: '' }
      try {
        const r = await window.yinxia.rescanFolder(root)
        if (r && (r as any).error) this.message = `重扫失败：${(r as any).message || (r as any).error}`
        else if (r) this.lastReport = r as ScanReport
      } finally {
        this.scanning = null
      }
      await this.load()
      await this.loadFolders()
    },
    async removeFolder(root: string, purgeTracks: boolean) {
      const r = await window.yinxia.removeFolder(root, { purgeTracks })
      if (this.activeFolder && this.activeFolder.toLowerCase().startsWith(root.toLowerCase())) {
        this.activeFolder = null
      }
      await this.loadFolders()
      await this.load()
      this.message = `已移除文件夹${purgeTracks ? `，并清理 ${r.removedTracks} 条曲库记录（磁盘文件未动）` : '（曲目仍在曲库中）'}`
    },
    async openFolder(root: string) {
      const r = await window.yinxia.openFolder(root)
      if (r && (r as any).error) this.message = `打开目录失败：${(r as any).error}`
    },
    async revealTrack(t: TrackRow) {
      await window.yinxia.revealPath(t.path)
    },

    // ---- 0.5.0 封面 ----
    applyCoverRow(row: TrackRow) {
      if (row) this.replaceRow(row)
      this.message = '封面已更新'
    },
    async batchCover() {
      this.coverProgress = { total: 0, done: 0, applied: 0, skipped: 0, current: '' }
      try {
        const r = await window.yinxia.coverBatch({ onlyMissing: true, limit: 800 })
        if (r && (r as any).error) this.message = `补封面失败：${(r as any).message || (r as any).error}`
        else this.message = `补封面完成：成功 ${r.applied} · 跳过 ${r.skipped} · 失败 ${r.failed}`
      } finally {
        this.coverProgress = null
      }
      await this.reloadCurrent()
    }
  }
})
