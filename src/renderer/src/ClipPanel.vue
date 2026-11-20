<!-- 音匣 · 剪辑工作台（M5.2：波形 · 选区 · 试听循环 · 选区导出） -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import WaveSurfer from 'wavesurfer.js'
import RegionsPlugin from 'wavesurfer.js/dist/plugins/regions.esm.js'
import { useLibraryStore } from './stores/library'
import { usePlayerStore } from './stores/player'
import type { ConvertFormat } from './types'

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

// ---- 试听 ----
const preLoading = ref(false)
const prePlaying = ref(false)
const loopOn = ref(true)
let audioCtx: AudioContext | null = null
let srcNode: AudioBufferSourceNode | null = null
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
const autoImport = ref(true)
const exporting = ref(false)
const expProgress = ref(0)
const expResult = ref('')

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

  const t1 = performance.now()
  const rp = RegionsPlugin.create({ dragSelection: true } as any)
  const inst = WaveSurfer.create({
    container: host.value!,
    height: 150,
    waveColor: '#9dc4ff',
    progressColor: '#1e6fff',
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

// ---- 试听（AudioBuffer 循环：循环点精确到采样，不重新 seek）----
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
  if (!audioCtx || !srcNode || !sel.value) return
  const elapsed = audioCtx.currentTime - previewStart
  const pos = loopOn.value && previewDur > 0 ? elapsed % previewDur : elapsed
  movePlayhead(sel.value.start + pos)
  if (!loopOn.value && elapsed >= previewDur) {
    stopPreview()
    return
  }
  playheadTimer = requestAnimationFrame(tickPlayhead)
}

async function togglePreview() {
  if (prePlaying.value || preLoading.value) {
    stopPreview()
    return
  }
  if (!sel.value || !track.value) {
    note.value = '先在波形上拖一个选区'
    return
  }
  // 主播放器还在响就先停，别两路声音叠一起
  if (player.playing) await player.toggle()
  error.value = ''
  note.value = ''
  preLoading.value = true
  const r = await window.yinxia
    .clipPreview({ path: track.value.path, start: sel.value.start, end: sel.value.end, rate: 48000 })
    .catch((e) => ({ ok: false, error: String(e?.message || e) }) as any)
  preLoading.value = false
  if (!r.ok || !r.data) {
    error.value = r.error || '选区解码失败'
    return
  }
  if (r.duration && r.duration < selDur.value - 0.05) {
    note.value = `选区超过 ${r.limit}s 上限，已按前 ${r.duration.toFixed(0)}s 试听`
  }
  const ctx = new AudioContext()
  const buf = ctx.createBuffer(2, r.frames, r.rate)
  const inter = new Float32Array(r.data.buffer, r.data.byteOffset, r.frames * 2)
  const L = buf.getChannelData(0)
  const R = buf.getChannelData(1)
  for (let i = 0; i < r.frames; i++) {
    L[i] = inter[i * 2]
    R[i] = inter[i * 2 + 1]
  }
  const node = ctx.createBufferSource()
  node.buffer = buf
  node.loop = loopOn.value
  node.connect(ctx.destination)
  node.start()
  audioCtx = ctx
  srcNode = node
  previewDur = buf.duration
  previewStart = ctx.currentTime
  prePlaying.value = true
  tickPlayhead()
}

function toggleLoop() {
  loopOn.value = !loopOn.value
  if (srcNode) srcNode.loop = loopOn.value
}

// ---- 导出 ----
async function doExport() {
  if (!sel.value || !track.value || exporting.value) return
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
    autoImport: autoImport.value
  })
  exporting.value = false
  if (!r.ok) {
    error.value = r.error || '导出失败'
    return
  }
  const nm = (r.outPath || '').split(/[\\/]/).pop()
  expResult.value = `已导出 ${nm} · ${((r.size || 0) / 1024).toFixed(0)}KB${r.imported ? ` · 已入库 ${r.imported} 首` : ''}`
  if (r.imported) void store.load()
}

onMounted(async () => {
  formats.value = await window.yinxia.convertFormats()
  applyExportDefaults()
  const cand = player.current || store.selectedRows[0] || store.rows[0]
  if (cand) void load(cand)
  window.yinxia.onWaveProgress((p) => {
    if (track.value && p.path === track.value.path) progress.value = p.progress
  })
  window.yinxia.onClipProgress((p) => (expProgress.value = p.progress))
})

onBeforeUnmount(() => {
  destroy()
})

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
        <div class="cl-sub">波形选区 · 试听循环 · 选区导出（多段拼接与删除选区在下个版本）</div>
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

    <div class="cl-ops">
      <div class="cl-card">
        <div class="cl-card-title">试听选区</div>
        <div class="cl-op-row">
          <button class="btn" :disabled="!sel || preLoading" @click="togglePreview">
            {{ preLoading ? '解码中…' : prePlaying ? '停止' : '播放选区' }}
          </button>
          <label class="cl-check"><input type="checkbox" :checked="loopOn" @change="toggleLoop" /> 循环</label>
        </div>
        <div class="cl-hint">把选区整段解到内存再循环，循环点精确到采样（不重新 seek，所以没有缝）。</div>
        <div class="cl-hint dim">选区上限 120 秒，超过按前 120 秒试听。</div>
      </div>

      <div class="cl-card">
        <div class="cl-card-title">导出选区</div>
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
          <label class="cl-check" style="margin-left: 10px"><input type="checkbox" v-model="autoImport" /> 导出后入库</label>
        </div>
        <div class="cl-op-row">
          <button class="btn" :disabled="!sel || exporting" @click="doExport">
            {{ exporting ? `导出中 ${Math.round(expProgress * 100)}%` : `导出选区${sel ? '（' + selDur.toFixed(1) + 's）' : ''}` }}
          </button>
          <span class="cl-hint">命名：原曲名_剪辑n.{{ fmt?.ext }}</span>
        </div>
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
.cl-sub { font-size: 12px; color: #5b7bb0; margin-top: 3px; }
.cl-badge { font-size: 11px; font-weight: 700; color: #fff; background: var(--grad); padding: 3px 10px; border-radius: 999px; }
.cl-card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px 12px; box-shadow: var(--shadow); }
.cl-card-title { font-size: 13px; font-weight: 700; color: var(--primary-deep); margin-bottom: 10px; }
.cl-pick { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; }
.cl-label { font-size: 12px; color: #5b7bb0; }
.cl-select { font-size: 12px; padding: 5px 8px; border-radius: 8px; border: 1px solid var(--line); background: #fbfdff; color: var(--ink); max-width: 300px; }
.cl-select.sm { max-width: 120px; }
.cl-meta { font-size: 11px; color: #7e93b8; }
.cl-spacer { flex: 1; }
.cl-wave-wrap { position: relative; background: #f7fbff; border: 1px solid var(--line); border-radius: 10px; padding: 6px; min-height: 162px; }
.cl-wave { min-height: 150px; }
/* wavesurfer v8 把波形和选区画在 shadow DOM 里，外部选择器进不去，只能用 ::part 上样式。
   选区默认只有填充色，压不住波形条 → 加左右描边，一眼能看出边界。 */
.cl-wave::part(region) {
  box-shadow: inset 2px 0 0 #1e6fff, inset -2px 0 0 #1e6fff;
}
.cl-wave::part(region-handle) {
  width: 9px;
  background: rgba(30, 111, 255, 0.55);
  border-radius: 2px;
}
.cl-overlay { position: absolute; inset: 6px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; background: rgba(247,251,255,.88); border-radius: 8px; }
.cl-spinner { width: 26px; height: 26px; border: 3px solid #d6e6ff; border-top-color: var(--primary); border-radius: 50%; animation: spin .9s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.cl-ov-text { font-size: 12px; color: var(--primary-deep); display: flex; flex-direction: column; align-items: center; gap: 4px; text-align: center; padding: 0 20px; }
.cl-ov-text.err { color: #b4552d; }
.cl-ov-hint { font-size: 11px; color: #7e93b8; }
.cl-stats { display: flex; gap: 18px; font-size: 11.5px; color: #5b7bb0; padding: 9px 2px 2px; flex-wrap: wrap; }
.cl-stats b { color: var(--primary-deep); }
.cl-stats .dim { color: #9aabc7; }
.cl-ops { display: grid; grid-template-columns: 1fr 1.45fr; gap: 14px; margin-top: 14px; }
.cl-op-row { display: flex; align-items: center; gap: 8px; margin-bottom: 9px; flex-wrap: wrap; }
.cl-num { width: 56px; font-size: 12px; padding: 4px 6px; border-radius: 7px; border: 1px solid var(--line); background: #fbfdff; color: var(--ink); }
.cl-check { display: flex; align-items: center; gap: 5px; font-size: 12px; color: var(--ink); cursor: pointer; }
.cl-check input { accent-color: var(--primary); }
.cl-hint { font-size: 11px; color: #7e93b8; line-height: 1.45; }
.cl-hint.dim { color: #9aabc7; }
.cl-bar { height: 6px; background: #eaf2ff; border-radius: 99px; overflow: hidden; margin-top: 4px; }
.cl-bar-fill { height: 100%; background: var(--grad); transition: width .2s ease; }
.cl-ok { font-size: 12px; color: #2fbf71; margin-top: 6px; }
.cl-note { font-size: 12px; color: #b4552d; margin-top: 10px; }
</style>
