<!-- 音匣 · 剪辑工作台（M5.2：波形 · 选区 · 试听 · 删除选区 · 多段拼接 · 撤销重做） -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import WaveSurfer from 'wavesurfer.js'
import RegionsPlugin from 'wavesurfer.js/dist/plugins/regions.esm.js'
import { useLibraryStore } from './stores/library'
import { usePlayerStore } from './stores/player'
import { appendSegment, clampTimeline, deleteRange, removeSegment, totalDuration } from '../../shared/timeline.mjs'
import { GAIN_MAX, GAIN_MIN, RINGTONE_MAX_SEC, RINGTONE_PRESET, clampGain, gainToLinear } from '../../shared/audio-filters.mjs'
import type { ConvertFormat } from './types'

type Seg = { path: string; title?: string; start: number; end: number }

const store = useLibraryStore()
const player = usePlayerStore()

const host = ref<HTMLElement | null>(null)
const ws = shallowRef<WaveSurfer | null>(null)
const regions = shallowRef<any>(null)
const playheadRegion = shallowRef<any>(null)

const track = ref<any>(null)
const loading = ref(false)
const progress = ref(0)
const error = ref('')
const note = ref('')

const stat = ref({ points: 0, fetchMs: 0, renderMs: 0, cached: false, duration: 0 })
const zoomed = ref(false)
const sel = ref<{ start: number; end: number } | null>(null)

// ---- 编辑轨 + 撤销栈 ----
const timeline = ref<Seg[]>([])
const past = ref<Seg[][]>([])
const future = ref<Seg[][]>([])
const tlDur = computed(() => totalDuration(timeline.value))
const canUndo = computed(() => past.value.length > 0)
const canRedo = computed(() => future.value.length > 0)

// ---- 试听 ----
const preLoading = ref(false)
const prePlaying = ref(false)
const preWhat = ref<'sel' | 'tl'>('sel')
const loopOn = ref(true)
let audioCtx: AudioContext | null = null
let srcNode: AudioBufferSourceNode | null = null
let gainNode: GainNode | null = null
let previewStart = 0
let playheadTimer = 0
let previewDur = 0

// ---- 导出 ----
const formats = ref<Record<string, ConvertFormat>>({})
const expFormat = ref('mp3')
const expBitrate = ref<number | null>(null)
const expBitDepth = ref<number | null>(null)
const expSampleRate = ref<number | null>(null)
const fadeIn = ref(0)
const fadeOut = ref(1)
const gainDb = ref(0)
const autoImport = ref(true)
const exporting = ref(false)
const expProgress = ref(0)
const expResult = ref('')

// ---- 剪辑工程（持久化）----
const projects = ref<any[]>([])
const curProjectId = ref(0)
const projName = ref('')
const savedSnap = ref('')
const snap = () => JSON.stringify(timeline.value)
const dirty = computed(() => snap() !== savedSnap.value)

const fmt = computed(() => formats.value[expFormat.value])
const selDur = computed(() => (sel.value ? Math.max(0, sel.value.end - sel.value.start) : 0))

function fmtTime(t: number) {
  if (!Number.isFinite(t)) return '0:00.00'
  const m = Math.floor(t / 60)
  const s = t - m * 60
  return `${m}:${s.toFixed(2).padStart(5, '0')}`
}

function applyExportDefaults() {
  const f = fmt.value
  if (!f) return
  expBitrate.value = f.lossy ? f.defaultBitrate ?? f.bitrates[0] ?? null : null
  expBitDepth.value = f.lossy ? null : f.defaultBitDepth ?? f.bitDepths[0] ?? null
  expSampleRate.value = null
}

// ---- 撤销栈（快照式，简单可靠）----
function commit(next: Seg[]) {
  past.value = [...past.value.slice(-49), timeline.value.map((s) => ({ ...s }))]
  future.value = []
  timeline.value = next
}

function undo() {
  if (!past.value.length) return
  const prev = past.value[past.value.length - 1]
  past.value = past.value.slice(0, -1)
  future.value = [...future.value, timeline.value.map((s) => ({ ...s }))]
  timeline.value = prev
  stopPreview()
}

function redo() {
  if (!future.value.length) return
  const next = future.value[future.value.length - 1]
  future.value = future.value.slice(0, -1)
  past.value = [...past.value, timeline.value.map((s) => ({ ...s }))]
  timeline.value = next
  stopPreview()
}

function resetTimeline() {
  if (!track.value) return
  commit([{ path: track.value.path, title: track.value.title, start: 0, end: stat.value.duration || track.value.duration || 0 }])
  note.value = '已重置为整首'
}

function deleteSel() {
  if (!sel.value || !track.value) {
    note.value = '先拖一个选区'
    return
  }
  const next = deleteRange(timeline.value, track.value.path, sel.value.start, sel.value.end)
  const unchanged = next.length === timeline.value.length && next.every((s, i) => s.start === timeline.value[i].start && s.end === timeline.value[i].end)
  if (unchanged) {
    note.value = '这一段本来就没内容（可能已经删过了）'
    return
  }
  commit(next)
  note.value = `已删除 ${selDur.value.toFixed(1)}s，编辑轨剩 ${next.length} 段`
  stopPreview()
}

function addSeg() {
  if (!sel.value || !track.value) {
    note.value = '先拖一个选区'
    return
  }
  commit(appendSegment(timeline.value, {
    path: track.value.path,
    title: track.value.title,
    start: sel.value.start,
    end: sel.value.end
  }))
  note.value = `已追加为第 ${timeline.value.length} 段（导出时按顺序接起来）`
}

function dropSeg(i: number) {
  commit(removeSegment(timeline.value, i))
  note.value = ''
}

// ---- 工程：保存 / 打开 / 导入 / 导出 ----
async function refreshProjects() {
  projects.value = await window.yinxia.clipProjectList()
}

async function saveProj() {
  if (!track.value) return
  if (!timeline.value.length) {
    note.value = '编辑轨是空的，没什么可存的'
    return
  }
  const r = await window.yinxia.clipProjectSave({
    id: curProjectId.value || null,
    name: projName.value || `${track.value.title || '未命名'} 剪辑`,
    trackPath: track.value.path,
    trackId: track.value.id ?? null,
    trackTitle: track.value.title || '',
    segments: timeline.value.map((s) => ({ path: s.path, title: s.title, start: s.start, end: s.end })),
    opts: {
      format: expFormat.value,
      bitrate: expBitrate.value,
      bitDepth: expBitDepth.value,
      sampleRate: expSampleRate.value,
      fadeIn: fadeIn.value,
      fadeOut: fadeOut.value,
      gainDb: gainDb.value
    }
  })
  if (!r.ok || !r.project) {
    error.value = r.error || '保存失败'
    return
  }
  curProjectId.value = r.project.id
  projName.value = r.project.name
  savedSnap.value = snap()
  await refreshProjects()
  note.value = `工程已保存：${r.project.name}（${r.project.segCount} 段 / ${(r.project.total / 60).toFixed(1)} 分）`
}

async function openProj(id: number) {
  if (!id) return
  const r = await window.yinxia.clipProjectLoad(id)
  if (!r.ok || !r.project) {
    error.value = r.error || '打开失败'
    return
  }
  const p = r.project
  const row =
    candidates.value.find((c) => c.path === p.trackPath) || {
      id: p.trackId ?? -1,
      path: p.trackPath,
      title: p.trackTitle || '',
      duration: p.total
    }
  await load(row)
  // load() 会把编辑轨重置成整首，这里再覆盖回工程里的片段
  timeline.value = p.segments.map((s) => ({ ...s }))
  past.value = []
  future.value = []
  curProjectId.value = p.id
  projName.value = p.name
  if (p.opts?.format && formats.value[p.opts.format]) {
    expFormat.value = p.opts.format
    applyExportDefaults()
    if (p.opts.bitrate != null) expBitrate.value = p.opts.bitrate
    if (p.opts.bitDepth != null) expBitDepth.value = p.opts.bitDepth
    if (p.opts.sampleRate != null) expSampleRate.value = p.opts.sampleRate
    if (p.opts.fadeIn != null) fadeIn.value = p.opts.fadeIn
    if (p.opts.fadeOut != null) fadeOut.value = p.opts.fadeOut
    if (p.opts.gainDb != null) gainDb.value = p.opts.gainDb
  }
  savedSnap.value = snap()
  note.value = `已打开工程「${p.name}」：${p.segCount} 段 / ${(p.total / 60).toFixed(1)} 分`
}

async function delProj() {
  if (!curProjectId.value) return
  await window.yinxia.clipProjectDelete(curProjectId.value)
  const gone = projects.value.find((p) => p.id === curProjectId.value)
  curProjectId.value = 0
  savedSnap.value = ''
  await refreshProjects()
  note.value = `已删除工程「${gone?.name || ''}」`
}

async function exportProj() {
  if (!curProjectId.value) {
    note.value = '先点「保存工程」，再导出成文件'
    return
  }
  const r = await window.yinxia.clipProjectExport(curProjectId.value)
  if (r.canceled) return
  note.value = r.ok ? `工程已导出：${(r.path || '').split(/[\\/]/).pop()}` : r.error || '导出失败'
}

async function importProj() {
  const r = await window.yinxia.clipProjectImport()
  if (r.canceled) return
  if (!r.ok || !r.project) {
    error.value = r.error || '导入失败'
    return
  }
  await refreshProjects()
  await openProj(r.project.id)
  if (r.missing) note.value = `已导入，但有 ${r.missing} 段源文件不在了（换机或删了文件）`
}

// ---- 波形 ----
function destroy() {
  stopPreview()
  try {
    ws.value?.destroy()
  } catch {}
  ws.value = null
  regions.value = null
  playheadRegion.value = null
}

async function load(t: any) {
  if (!t) return
  track.value = t
  loading.value = true
  progress.value = 0
  error.value = ''
  note.value = ''
  sel.value = null
  expResult.value = ''
  destroy()

  const t0 = performance.now()
  const r = await window.yinxia.wavePeaks({ path: t.path, buckets: 1600 })
  const fetchMs = Math.round(performance.now() - t0)
  if (!r.ok || !r.peaks?.length) {
    loading.value = false
    error.value = r.reason || '波形解析失败'
    return
  }
  stat.value = {
    points: r.peaks.length,
    fetchMs,
    renderMs: 0,
    cached: !!r.cached,
    duration: r.duration || 0
  }
  // 换曲目 → 编辑轨重置为整首，历史清空
  timeline.value = [{ path: t.path, title: t.title, start: 0, end: r.duration || t.duration || 0 }]
  past.value = []
  future.value = []
  curProjectId.value = 0
  projName.value = `${t.title || '未命名'} 剪辑`
  savedSnap.value = snap()

  const t1 = performance.now()
  const rp = RegionsPlugin.create({ dragSelection: true } as any)
  const inst = WaveSurfer.create({
    container: host.value!,
    height: 150,
    waveColor: '#9dc4ff',
    progressColor: 'var(--primary)',
    cursorColor: '#0f3d91',
    cursorWidth: 2,
    barWidth: 2,
    barGap: 1,
    barRadius: 2,
    normalize: true,
    interact: true,
    peaks: [r.peaks as number[]],
    duration: r.duration || t.duration || 0
  } as any)
  inst.registerPlugin(rp)
  ws.value = inst
  regions.value = rp

  rp.on('region-created', (reg: any) => {
    if (reg.id === 'playhead') return
    for (const other of Object.values(rp.getRegions()) as any[]) {
      if (other !== reg && other.id !== 'playhead') other.remove()
    }
    sel.value = { start: reg.start, end: reg.end }
    stopPreview()
  })
  rp.on('region-updated', (reg: any) => {
    if (reg.id === 'playhead') return
    sel.value = { start: reg.start, end: reg.end }
    stopPreview()
  })

  inst.on('ready', () => {
    stat.value.renderMs = Math.round(performance.now() - t1)
    loading.value = false
  })
  inst.on('error', (e: any) => {
    error.value = String(e?.message || e)
    loading.value = false
  })
  setTimeout(() => {
    if (loading.value && ws.value) {
      stat.value.renderMs = Math.round(performance.now() - t1)
      loading.value = false
    }
  }, 1200)
}

function setZoom() {
  zoomed.value = !zoomed.value
  ws.value?.zoom(zoomed.value ? 80 : 0)
}

function addRegion() {
  if (!regions.value) return
  const dur = stat.value.duration || 1
  const start = Math.min(Math.max(0, dur * 0.25), Math.max(0, dur - 10))
  regions.value.addRegion({ start, end: Math.min(dur, start + 10), color: 'rgba(30,111,255,.30)' })
}

// ---- 试听（把片段解进内存再播，循环点精确到采样）----
function stopPreview() {
  if (playheadTimer) {
    cancelAnimationFrame(playheadTimer)
    playheadTimer = 0
  }
  try {
    srcNode?.stop()
  } catch {}
  try {
    srcNode?.disconnect()
  } catch {}
  srcNode = null
  gainNode = null
  try {
    audioCtx?.close()
  } catch {}
  audioCtx = null
  prePlaying.value = false
  if (playheadRegion.value) {
    try {
      playheadRegion.value.remove()
    } catch {}
    playheadRegion.value = null
  }
}

function movePlayhead(t: number) {
  const rp = regions.value
  if (!rp) return
  if (!playheadRegion.value) {
    playheadRegion.value = rp.addRegion({
      id: 'playhead',
      start: t,
      end: t + 0.05,
      color: 'rgba(15,61,145,0.85)',
      drag: false,
      resize: false
    })
  } else {
    try {
      playheadRegion.value.setOptions({ start: t, end: t + 0.05 })
    } catch {}
  }
}

function tickPlayhead() {
  if (!audioCtx || !srcNode) return
  const elapsed = audioCtx.currentTime - previewStart
  const pos = loopOn.value && previewDur > 0 ? elapsed % previewDur : elapsed
  // 选区试听：播放头相对选区起点；编辑轨试听：按缩到 120s 的时间轴映射
  const base = preWhat.value === 'sel' && sel.value ? sel.value.start : 0
  movePlayhead(base + pos)
  if (!loopOn.value && elapsed >= previewDur) {
    stopPreview()
    return
  }
  playheadTimer = requestAnimationFrame(tickPlayhead)
}

/** 把若干段解码并拼成一整块交错 f32 */
async function decodeSegments(segs: Seg[]) {
  const chunks: Float32Array[] = []
  let rate = 48000
  for (const s of segs) {
    const r = await window.yinxia.clipPreview({ path: s.path, start: s.start, end: s.end, rate: 48000 })
    if (!r.ok || !r.data) throw new Error(r.error || '解码失败')
    rate = r.rate || 48000
    chunks.push(new Float32Array(r.data.buffer, r.data.byteOffset, (r.frames || 0) * 2))
  }
  const frames = chunks.reduce((n, c) => n + c.length / 2, 0)
  return { chunks, frames, rate }
}

async function playInterleaved(what: 'sel' | 'tl') {
  const segs: Seg[] =
    what === 'sel'
      ? sel.value && track.value
        ? [{ path: track.value.path, title: track.value.title, start: sel.value.start, end: sel.value.end }]
        : []
      : (clampTimeline(timeline.value, 120) as Seg[])
  if (!segs.length) {
    note.value = what === 'sel' ? '先拖一个选区' : '编辑轨是空的'
    return
  }
  if (player.playing) await player.toggle()
  preWhat.value = what
  preLoading.value = true
  error.value = ''
  note.value = ''
  try {
    const { chunks, frames, rate } = await decodeSegments(segs)
    const total = frames / rate
    if (what === 'tl' && total < tlDur.value - 0.05) {
      note.value = `编辑轨超过 120s，试听只放前 ${total.toFixed(0)}s`
    }
    const ctx = new AudioContext()
    const buf = ctx.createBuffer(2, frames, rate)
    const L = buf.getChannelData(0)
    const R = buf.getChannelData(1)
    let off = 0
    for (const c of chunks) {
      const n = c.length / 2
      for (let i = 0; i < n; i++) {
        L[off + i] = c[i * 2]
        R[off + i] = c[i * 2 + 1]
      }
      off += n
    }
    const node = ctx.createBufferSource()
    node.buffer = buf
    node.loop = loopOn.value
    // 试听就按导出的增益走，听到什么就导出什么
    const g = ctx.createGain()
    g.gain.value = gainToLinear(gainDb.value)
    node.connect(g)
    g.connect(ctx.destination)
    node.start()
    audioCtx = ctx
    srcNode = node
    gainNode = g
    previewDur = buf.duration
    previewStart = ctx.currentTime
    prePlaying.value = true
    tickPlayhead()
  } catch (e: any) {
    error.value = String(e?.message || e)
  } finally {
    preLoading.value = false
  }
}

function togglePreview(what: 'sel' | 'tl') {
  if (prePlaying.value || preLoading.value) {
    stopPreview()
    return
  }
  void playInterleaved(what)
}

function toggleLoop() {
  loopOn.value = !loopOn.value
  if (srcNode) srcNode.loop = loopOn.value
}

// 拖动增益时试听立刻跟着变（不必停掉重播）
watch(gainDb, (v) => {
  if (gainNode) gainNode.gain.value = gainToLinear(v)
})

// ---- 导出 ----
function reportExport(r: any) {
  const nm = (r.outPath || '').split(/[\\/]/).pop()
  const seg = r.segments ? ` · ${r.segments} 段 / ${(r.duration || 0).toFixed(1)}s` : ''
  expResult.value = `已导出 ${nm} · ${((r.size || 0) / 1024).toFixed(0)}KB${seg}${r.imported ? ` · 已入库 ${r.imported} 首` : ''}`
  if (r.imported) void store.load()
}

/**
 * 铃声模板：≤40s + 自动淡入淡出 + MP3 320k。
 * 有选区就用选区（超出 40s 截前 40s），没选区就用编辑轨前 40s。
 */
async function exportRingtone() {
  if (!track.value || exporting.value) return
  expFormat.value = RINGTONE_PRESET.format
  applyExportDefaults()
  expBitrate.value = RINGTONE_PRESET.bitrate
  fadeIn.value = RINGTONE_PRESET.fadeIn
  fadeOut.value = RINGTONE_PRESET.fadeOut

  const segs = sel.value
    ? [
        {
          path: track.value.path,
          title: track.value.title,
          start: sel.value.start,
          end: Math.min(sel.value.end, sel.value.start + RINGTONE_MAX_SEC)
        }
      ]
    : (clampTimeline(timeline.value, RINGTONE_MAX_SEC) as Seg[])
  if (!segs.length) {
    note.value = '先选一段（或让编辑轨里有内容）'
    return
  }
  const dur = totalDuration(segs)
  exporting.value = true
  expProgress.value = 0
  expResult.value = ''
  note.value = `铃声模板：${dur.toFixed(1)}s · MP3 320k · 淡入 ${RINGTONE_PRESET.fadeIn}s / 淡出 ${RINGTONE_PRESET.fadeOut}s`
  const r = await window.yinxia.clipTimelineExport({
    segments: segs.map((s) => ({ path: s.path, title: s.title, start: s.start, end: s.end })),
    format: RINGTONE_PRESET.format,
    bitrate: RINGTONE_PRESET.bitrate,
    fadeIn: RINGTONE_PRESET.fadeIn,
    fadeOut: RINGTONE_PRESET.fadeOut,
    gainDb: gainDb.value,
    tag: RINGTONE_PRESET.tag,
    autoImport: autoImport.value
  })
  exporting.value = false
  if (!r.ok) {
    error.value = r.error || '铃声导出失败'
    return
  }
  reportExport(r)
}

async function doExportTimeline() {
  if (!timeline.value.length || exporting.value) return
  exporting.value = true
  expProgress.value = 0
  expResult.value = ''
  note.value = ''
  const r = await window.yinxia.clipTimelineExport({
    segments: timeline.value.map((s) => ({ path: s.path, title: s.title, start: s.start, end: s.end })),
    format: expFormat.value,
    bitrate: expBitrate.value,
    bitDepth: expBitDepth.value,
    sampleRate: expSampleRate.value,
    fadeIn: fadeIn.value,
    fadeOut: fadeOut.value,
    gainDb: gainDb.value,
    autoImport: autoImport.value
  })
  exporting.value = false
  if (!r.ok) {
    error.value = r.error || '导出失败'
    return
  }
  reportExport(r)
}

async function doExportSel() {  if (!sel.value || !track.value || exporting.value) return
  if (selDur.value < 0.05) {
    note.value = '选区太短'
    return
  }
  exporting.value = true
  expProgress.value = 0
  expResult.value = ''
  note.value = ''
  const r = await window.yinxia.clipExport({
    path: track.value.path,
    start: sel.value.start,
    end: sel.value.end,
    format: expFormat.value,
    bitrate: expBitrate.value,
    bitDepth: expBitDepth.value,
    sampleRate: expSampleRate.value,
    fadeIn: fadeIn.value,
    fadeOut: fadeOut.value,
    gainDb: gainDb.value,
    autoImport: autoImport.value
  })
  exporting.value = false
  if (!r.ok) {
    error.value = r.error || '导出失败'
    return
  }
  reportExport(r)
}

onMounted(async () => {
  formats.value = await window.yinxia.convertFormats()
  applyExportDefaults()
  await refreshProjects()
  const cand = player.current || store.selectedRows[0] || store.rows[0]
  if (cand) void load(cand)
  window.yinxia.onWaveProgress((p) => {
    if (track.value && p.path === track.value.path) progress.value = p.progress
  })
  window.yinxia.onClipProgress((p) => (expProgress.value = p.progress))
})

onBeforeUnmount(destroy)

const candidates = computed(() => {
  const list = store.selectedRows.length ? store.selectedRows : store.rows
  return list.slice(0, 40)
})
</script>

<template>
  <div class="clip-view">
    <div class="cl-head">
      <div>
        <div class="cl-title">剪辑工作台</div>
        <div class="cl-sub">波形选区 · 试听 · 删除选区 · 多段拼接 · 撤销重做</div>
      </div>
      <div class="cl-badge">M5.2</div>
    </div>

    <div class="cl-card">
      <div class="cl-pick">
        <span class="cl-label">曲目</span>
        <select
          class="cl-select"
          :value="track?.id ?? ''"
          @change="load(candidates.find(c => c.id === +($event.target as HTMLSelectElement).value))"
        >
          <option v-for="c in candidates" :key="c.id" :value="c.id">{{ c.title }}</option>
        </select>
        <span v-if="track" class="cl-meta">{{ track.format?.toUpperCase() }} · {{ fmtTime(stat.duration || track.duration || 0) }}</span>
        <span class="cl-spacer" />
        <button class="btn ghost thin" @click="setZoom">{{ zoomed ? '适应宽度' : '放大' }}</button>
        <button class="btn ghost thin" @click="addRegion">加选区</button>
      </div>

      <div class="cl-wave-wrap">
        <div ref="host" class="cl-wave" />
        <div v-if="loading" class="cl-overlay">
          <div class="cl-spinner" />
          <div class="cl-ov-text">
            解析波形 {{ Math.round(progress * 100) }}%
            <span class="cl-ov-hint">DSD 首次解析较慢（2~11 秒），之后走缓存秒开</span>
          </div>
        </div>
        <div v-if="error && !loading" class="cl-overlay"><div class="cl-ov-text err">{{ error }}</div></div>
      </div>

      <div class="cl-stats">
        <span>峰值点 <b>{{ stat.points }}</b></span>
        <span>取数 <b>{{ stat.fetchMs }}ms</b>{{ stat.cached ? '（缓存）' : '（首次计算）' }}</span>
        <span>渲染 <b>{{ stat.renderMs }}ms</b></span>
        <span v-if="sel">选区 <b>{{ fmtTime(sel.start) }} → {{ fmtTime(sel.end) }}</b> · 时长 <b>{{ selDur.toFixed(2) }}s</b></span>
        <span v-else class="dim">在波形上拖拽即可选区</span>
      </div>
    </div>

    <!-- 编辑轨 -->
    <div class="cl-card cl-tl">
      <div class="cl-tl-head">
        <span class="cl-card-title" style="margin: 0">编辑轨</span>
        <span class="cl-tl-sum">{{ timeline.length }} 段 · 共 {{ fmtTime(tlDur) }}</span>
        <span class="cl-spacer" />
        <button class="btn ghost thin" :disabled="!sel" @click="addSeg">加为片段</button>
        <button class="btn ghost thin" :disabled="!sel" @click="deleteSel">删除选区</button>
        <button class="btn ghost thin" :disabled="!canUndo" @click="undo">↶ 撤销</button>
        <button class="btn ghost thin" :disabled="!canRedo" @click="redo">↷ 重做</button>
        <button class="btn ghost thin" @click="resetTimeline">重置</button>
      </div>

      <div class="cl-proj">
        <span class="cl-label">工程</span>
        <input class="cl-proj-name" v-model="projName" placeholder="工程名（默认 曲名 剪辑）" />
        <button class="btn ghost thin" :disabled="!timeline.length" @click="saveProj">
          {{ curProjectId ? '保存修改' : '保存工程' }}
        </button>
        <select class="cl-select sm" :value="curProjectId" @change="openProj(+($event.target as HTMLSelectElement).value)">
          <option :value="0">打开工程…</option>
          <option v-for="p in projects" :key="p.id" :value="p.id">
            {{ p.name }}（{{ p.segCount }}段/{{ (p.total / 60).toFixed(1) }}分）
          </option>
        </select>
        <button class="btn ghost thin" :disabled="!curProjectId" @click="exportProj">导出文件</button>
        <button class="btn ghost thin" @click="importProj">导入文件</button>
        <button v-if="curProjectId" class="btn ghost thin" @click="delProj">删除工程</button>
        <span v-if="dirty" class="cl-dirty">● 未保存</span>
        <span v-else-if="curProjectId" class="cl-saved">已保存</span>
      </div>

      <div class="cl-segs">
        <div v-for="(s, i) in timeline" :key="i" class="cl-seg">
          <span class="cl-seg-idx">{{ i + 1 }}</span>
          <span class="cl-seg-name">{{ s.title || s.path.split(/[\\/]/).pop() }}</span>
          <span class="cl-seg-time">{{ fmtTime(s.start) }}–{{ fmtTime(s.end) }}</span>
          <span class="cl-seg-dur">{{ (s.end - s.start).toFixed(1) }}s</span>
          <span class="cl-seg-x" @click="dropSeg(i)">✕</span>
        </div>
        <div v-if="!timeline.length" class="cl-empty">编辑轨空了（都删掉了）——点「重置」恢复整首</div>
      </div>
    </div>

    <div class="cl-ops">
      <div class="cl-card">
        <div class="cl-card-title">试听</div>
        <div class="cl-op-row">
          <button class="btn" :disabled="!sel || preLoading" @click="togglePreview('sel')">
            {{ preLoading && preWhat === 'sel' ? '解码中…' : prePlaying && preWhat === 'sel' ? '停止' : '试听选区' }}
          </button>
          <button class="btn ghost" :disabled="!timeline.length || preLoading" @click="togglePreview('tl')">
            {{ preLoading && preWhat === 'tl' ? '解码中…' : prePlaying && preWhat === 'tl' ? '停止' : '试听编辑轨' }}
          </button>
          <label class="cl-check"><input type="checkbox" :checked="loopOn" @change="toggleLoop" /> 循环</label>
        </div>
        <div class="cl-hint">整段解进内存再循环，循环点精确到采样；编辑轨试听会先把各段拼好再放。</div>
        <div class="cl-hint dim">单次试听上限 120 秒。</div>
      </div>

      <div class="cl-card">
        <div class="cl-card-title">导出</div>
        <div class="cl-op-row">
          <span class="cl-label">格式</span>
          <select class="cl-select sm" v-model="expFormat" @change="applyExportDefaults">
            <option v-for="(f, k) in formats" :key="k" :value="k">{{ f.label }}</option>
          </select>
          <select v-if="fmt?.lossy && fmt.bitrates.length" class="cl-select sm" v-model.number="expBitrate">
            <option v-for="b in fmt.bitrates" :key="b" :value="b">{{ b }}k</option>
          </select>
          <select v-if="!fmt?.lossy && fmt?.bitDepths.length" class="cl-select sm" v-model.number="expBitDepth">
            <option v-for="b in fmt.bitDepths" :key="b" :value="b">{{ b }}bit</option>
          </select>
          <select class="cl-select sm" v-model.number="expSampleRate">
            <option :value="null">原采样率</option>
            <option v-for="s in fmt?.sampleRates || []" :key="s" :value="s">{{ (s / 1000).toFixed(1) }}k</option>
          </select>
        </div>
        <div class="cl-op-row">
          <span class="cl-label">淡入</span>
          <input class="cl-num" type="number" min="0" max="10" step="0.1" v-model.number="fadeIn" /> s
          <span class="cl-label" style="margin-left: 8px">淡出</span>
          <input class="cl-num" type="number" min="0" max="10" step="0.1" v-model.number="fadeOut" /> s
          <span class="cl-label" style="margin-left: 8px">增益</span>
          <input class="cl-num" type="number" :min="GAIN_MIN" :max="GAIN_MAX" step="0.5" v-model.number="gainDb" /> dB
          <span class="cl-hint dim" v-if="gainDb > 0">正向增益可能削顶</span>
          <label class="cl-check" style="margin-left: 10px"><input type="checkbox" v-model="autoImport" /> 导出后入库</label>
        </div>
        <div class="cl-op-row">
          <button class="btn" :disabled="!sel || exporting" @click="doExportSel">
            {{ exporting ? `导出中 ${Math.round(expProgress * 100)}%` : `导出选区${sel ? '（' + selDur.toFixed(1) + 's）' : ''}` }}
          </button>
          <button class="btn ghost" :disabled="!timeline.length || exporting" @click="doExportTimeline">
            {{ exporting ? '导出中…' : `导出编辑轨（${timeline.length} 段 / ${(tlDur / 60).toFixed(1)} 分）` }}
          </button>
          <button class="btn ghost" :disabled="(!sel && !timeline.length) || exporting" @click="exportRingtone">
            🔔 铃声模板
          </button>
        </div>
        <div class="cl-hint">铃声模板：≤{{ RINGTONE_MAX_SEC }}s + 自动淡入淡出 + MP3 320k，命名 <b>原曲名_铃声n</b>。</div>
        <div class="cl-hint">命名：单段 <b>原曲名_剪辑n</b>，多段 <b>原曲名_拼接n</b>（原曲名取第一段）。</div>
        <div v-if="exporting" class="cl-bar"><div class="cl-bar-fill" :style="{ width: Math.round(expProgress * 100) + '%' }" /></div>
        <div v-if="expResult" class="cl-ok">{{ expResult }}</div>
      </div>
    </div>

    <div v-if="note" class="cl-note">{{ note }}</div>
  </div>
</template>

<style scoped>
.clip-view { padding: 14px 16px 18px; background: rgba(242,247,255,.95); border-radius: 16px; box-shadow: var(--shadow); }
.cl-head { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 12px; }
.cl-title { font-size: 18px; font-weight: 800; color: var(--primary-deep); }
.cl-sub { font-size: 12px; color: var(--text-muted); margin-top: 3px; }
.cl-badge { font-size: 11px; font-weight: 700; color: #fff; background: var(--grad); padding: 3px 10px; border-radius: 999px; }
.cl-card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px 12px; box-shadow: var(--shadow); }
.cl-card-title { font-size: 13px; font-weight: 700; color: var(--primary-deep); margin-bottom: 10px; }
.cl-pick { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; }
.cl-label { font-size: 12px; color: var(--text-muted); }
.cl-select { font-size: 12px; padding: 5px 8px; border-radius: 8px; border: 1px solid var(--line); background: #fbfdff; color: var(--ink); max-width: 300px; }
.cl-select.sm { max-width: 120px; }
.cl-meta { font-size: 11px; color: var(--text-faint); }
.cl-spacer { flex: 1; }
.cl-wave-wrap { position: relative; background: var(--bg); border: 1px solid var(--line); border-radius: 10px; padding: 6px; min-height: 162px; }
.cl-wave { min-height: 150px; }
/* wavesurfer v8 把波形和选区画在 shadow DOM 里，外部选择器进不去，只能用 ::part 上样式 */
.cl-wave::part(region) { box-shadow: inset 2px 0 0 var(--primary), inset -2px 0 0 var(--primary); }
.cl-wave::part(region-handle) { width: 9px; background: rgba(30, 111, 255, 0.55); border-radius: 2px; }
.cl-overlay { position: absolute; inset: 6px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; background: rgba(247,251,255,.88); border-radius: 8px; }
.cl-spinner { width: 26px; height: 26px; border: 3px solid #d6e6ff; border-top-color: var(--primary); border-radius: 50%; animation: spin .9s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.cl-ov-text { font-size: 12px; color: var(--primary-deep); display: flex; flex-direction: column; align-items: center; gap: 4px; text-align: center; padding: 0 20px; }
.cl-ov-text.err { color: #b4552d; }
.cl-ov-hint { font-size: 11px; color: var(--text-faint); }
.cl-stats { display: flex; gap: 18px; font-size: 11.5px; color: var(--text-muted); padding: 9px 2px 2px; flex-wrap: wrap; }
.cl-stats b { color: var(--primary-deep); }
.cl-stats .dim { color: var(--text-faintest); }
.cl-tl { margin-top: 14px; }
.cl-tl-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
.cl-tl-sum { font-size: 11.5px; color: var(--text-faint); }
.cl-proj { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 8px 0 10px; border-top: 1px dashed var(--line); margin-bottom: 6px; }
.cl-proj-name { font-size: 12px; padding: 5px 9px; border-radius: 8px; border: 1px solid var(--line); background: #fbfdff; color: var(--ink); width: 200px; }
.cl-dirty { font-size: 11.5px; color: #c47a1a; font-weight: 600; }
.cl-saved { font-size: 11.5px; color: #2fbf71; }
.cl-segs { display: flex; gap: 8px; flex-wrap: wrap; }
.cl-seg { display: flex; align-items: center; gap: 8px; background: #f2f7ff; border: 1px solid var(--line); border-radius: 9px; padding: 5px 9px; font-size: 11.5px; color: var(--ink); }
.cl-seg-idx { width: 17px; height: 17px; border-radius: 50%; background: var(--grad); color: #fff; font-size: 10px; display: flex; align-items: center; justify-content: center; font-weight: 700; }
.cl-seg-name { max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cl-seg-time { color: var(--text-faint); }
.cl-seg-dur { color: var(--primary-deep); font-weight: 600; }
.cl-seg-x { color: var(--text-faintest); cursor: pointer; }
.cl-seg-x:hover { color: #e2604a; }
.cl-empty { font-size: 12px; color: var(--text-faintest); padding: 4px 0; }
.cl-ops { display: grid; grid-template-columns: 1fr 1.5fr; gap: 14px; margin-top: 14px; }
.cl-op-row { display: flex; align-items: center; gap: 8px; margin-bottom: 9px; flex-wrap: wrap; }
.cl-num { width: 56px; font-size: 12px; padding: 4px 6px; border-radius: 7px; border: 1px solid var(--line); background: #fbfdff; color: var(--ink); }
.cl-check { display: flex; align-items: center; gap: 5px; font-size: 12px; color: var(--ink); cursor: pointer; }
.cl-check input { accent-color: var(--primary); }
.cl-hint { font-size: 11px; color: var(--text-faint); line-height: 1.45; }
.cl-hint.dim { color: var(--text-faintest); }
.cl-bar { height: 6px; background: var(--row-hover); border-radius: 99px; overflow: hidden; margin-top: 4px; }
.cl-bar-fill { height: 100%; background: var(--grad); transition: width .2s ease; }
.cl-ok { font-size: 12px; color: #2fbf71; margin-top: 6px; }
.cl-note { font-size: 12px; color: #b4552d; margin-top: 10px; }
</style>
