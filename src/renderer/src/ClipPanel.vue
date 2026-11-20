<!-- 音匣 · 剪辑工作台（M5.2 第一版：波形与选区，含性能读数） -->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import WaveSurfer from 'wavesurfer.js'
import RegionsPlugin from 'wavesurfer.js/dist/plugins/regions.esm.js'
import { useLibraryStore } from './stores/library'
import { usePlayerStore } from './stores/player'

const store = useLibraryStore()
const player = usePlayerStore()

const host = ref<HTMLElement | null>(null)
const ws = shallowRef<WaveSurfer | null>(null)
const regions = shallowRef<any>(null)

const track = ref<any>(null)
const loading = ref(false)
const progress = ref(0)
const error = ref('')

// 性能读数（评估用，后续可折叠隐藏）
const stat = ref({ points: 0, fetchMs: 0, renderMs: 0, cached: false, duration: 0, mkMs: 0 })
const zoom = ref(0)
const sel = ref<{ start: number; end: number } | null>(null)

const ready = computed(() => !!track.value && stat.value.points > 0)

function fmt(t: number) {
  if (!Number.isFinite(t)) return '0:00.00'
  const m = Math.floor(t / 60)
  const s = t - m * 60
  return `${m}:${s.toFixed(2).padStart(5, '0')}`
}

async function load(t: any) {
  if (!t) return
  track.value = t
  loading.value = true
  progress.value = 0
  error.value = ''
  sel.value = null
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
    duration: r.duration || 0,
    mkMs: r.ms || 0
  }

  // 静态渲染：只喂 peaks + duration，不让 wavesurfer 去 decodeAudioData 整首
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
    // 只保留一个选区
    for (const other of Object.values(rp.getRegions()) as any[]) {
      if (other !== reg) other.remove()
    }
    sel.value = { start: reg.start, end: reg.end }
  })
  rp.on('region-updated', (reg: any) => {
    sel.value = { start: reg.start, end: reg.end }
  })

  inst.on('ready', () => {
    stat.value.renderMs = Math.round(performance.now() - t1)
    loading.value = false
  })
  inst.on('error', (e: any) => {
    error.value = String(e?.message || e)
    loading.value = false
  })
  // peaks 模式没有媒体源，ready 可能不触发；给个兜底
  setTimeout(() => {
    if (loading.value && ws.value) {
      stat.value.renderMs = Math.round(performance.now() - t1)
      loading.value = false
    }
  }, 1200)
}

function destroy() {
  try {
    ws.value?.destroy()
  } catch {}
  ws.value = null
  regions.value = null
}

function setZoom(v: number) {
  zoom.value = v
  ws.value?.zoom(v)
}

function addRegion() {
  if (!regions.value) return
  const dur = stat.value.duration || 1
  regions.value.addRegion({ start: dur * 0.25, end: Math.min(dur, dur * 0.25 + 10), color: 'rgba(30,111,255,.18)' })
}

function playSel() {
  if (!ws.value || !sel.value) return
  // 评估版只有 peaks（没有媒体源）：真试听要接引擎B 的 PCM 泵 + 选区循环，
  // 那是 M5.2 下半场的事，这里不假装能播。
  error.value = '试听选区需要接入解码泵（M5.2 下半场），当前版本只验证波形与选区'
}

onMounted(() => {
  const cand = player.current || store.selectedRows[0] || store.rows[0]
  if (cand) void load(cand)
  window.yinxia.onWaveProgress((p) => {
    if (track.value && p.path === track.value.path) progress.value = p.progress
  })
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
        <div class="cl-sub">波形选区 · 多段拼接 · 淡入淡出 · 铃声模板（M5.2 第一版：波形与选区）</div>
      </div>
      <div class="cl-badge">M5.2</div>
    </div>

    <div class="cl-card">
      <div class="cl-pick">
        <span class="cl-label">曲目</span>
        <select class="cl-select" :value="track?.id ?? ''" @change="load(candidates.find(c => c.id === +($event.target as HTMLSelectElement).value))">
          <option v-for="c in candidates" :key="c.id" :value="c.id">{{ c.title }}</option>
        </select>
        <span v-if="track" class="cl-meta">{{ track.format?.toUpperCase() }} · {{ fmt(stat.duration || track.duration || 0) }}</span>
        <span class="cl-spacer" />
        <button class="btn ghost thin" @click="setZoom(zoom ? 0 : 80)">{{ zoom ? '适应宽度' : '放大 80px/s' }}</button>
        <button class="btn ghost thin" @click="addRegion">加选区</button>
        <button class="btn ghost thin" :disabled="!sel" @click="playSel">试听选区</button>
      </div>

      <div class="cl-wave-wrap">
        <div ref="host" class="cl-wave" />
        <div v-if="loading" class="cl-overlay">
          <div class="cl-spinner" />
          <div class="cl-ov-text">
            解析波形 {{ Math.round(progress * 100) }}%
            <span class="cl-ov-hint">DSD 首次解析较慢（约 2~11 秒），之后走缓存秒开</span>
          </div>
        </div>
        <div v-if="error" class="cl-overlay"><div class="cl-ov-text err">{{ error }}</div></div>
      </div>

      <div class="cl-stats">
        <span>峰值点 <b>{{ stat.points }}</b></span>
        <span>取数 <b>{{ stat.fetchMs }}ms</b>{{ stat.cached ? '（缓存）' : '（首次计算）' }}</span>
        <span>渲染 <b>{{ stat.renderMs }}ms</b></span>
        <span v-if="sel">选区 <b>{{ fmt(sel.start) }} → {{ fmt(sel.end) }}</b> · 时长 <b>{{ (sel.end - sel.start).toFixed(2) }}s</b></span>
        <span v-else class="dim">在波形上拖拽即可选区</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.clip-view { padding: 14px 16px 18px; background: rgba(242,247,255,.95); border-radius: 16px; box-shadow: var(--shadow); }
.cl-head { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 12px; }
.cl-title { font-size: 18px; font-weight: 800; color: var(--primary-deep); }
.cl-sub { font-size: 12px; color: #5b7bb0; margin-top: 3px; }
.cl-badge { font-size: 11px; font-weight: 700; color: #fff; background: var(--grad); padding: 3px 10px; border-radius: 999px; }
.cl-card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px 10px; box-shadow: var(--shadow); }
.cl-pick { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; }
.cl-label { font-size: 12px; color: #5b7bb0; }
.cl-select { font-size: 12px; padding: 5px 8px; border-radius: 8px; border: 1px solid var(--line); background: #fbfdff; color: var(--ink); max-width: 300px; }
.cl-meta { font-size: 11px; color: #7e93b8; }
.cl-spacer { flex: 1; }
.cl-wave-wrap { position: relative; background: #f7fbff; border: 1px solid var(--line); border-radius: 10px; padding: 6px; min-height: 162px; }
.cl-wave { min-height: 150px; }
.cl-overlay { position: absolute; inset: 6px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; background: rgba(247,251,255,.86); border-radius: 8px; }
.cl-spinner { width: 26px; height: 26px; border: 3px solid #d6e6ff; border-top-color: var(--primary); border-radius: 50%; animation: spin 0.9s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.cl-ov-text { font-size: 12px; color: var(--primary-deep); display: flex; flex-direction: column; align-items: center; gap: 4px; }
.cl-ov-text.err { color: #b4552d; }
.cl-ov-hint { font-size: 11px; color: #7e93b8; }
.cl-stats { display: flex; gap: 18px; font-size: 11.5px; color: #5b7bb0; padding: 9px 2px 2px; flex-wrap: wrap; }
.cl-stats b { color: var(--primary-deep); }
.cl-stats .dim { color: #9aabc7; }
</style>
