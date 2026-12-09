<script setup lang="ts">
// 音匣 · 封面选择器（0.5.0）
// 缺封面 → 按歌名联网检索候选；识别不对 → 用户自己改选、贴链接或换成本地图片。
import { computed, ref, watch } from 'vue'
import type { CoverCandidate, TrackRow } from '../types'

const props = defineProps<{ open: boolean; track: TrackRow | null }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'applied', row: TrackRow): void }>()

const loading = ref(false)
const error = ref('')
const candidates = ref<CoverCandidate[]>([])
const manualUrl = ref('')
const busyId = ref('')

const trackLabel = computed(() =>
  props.track ? `${props.track.title}${props.track.artist ? ' · ' + props.track.artist : ''}` : ''
)
const sourceLabel: Record<string, string> = { itunes: 'iTunes', deezer: 'Deezer', local: '本地', online: '在线' }

async function search() {
  if (!props.track) return
  loading.value = true
  error.value = ''
  candidates.value = []
  try {
    const r = await window.yinxia.coverSearch({
      title: props.track.title,
      artist: props.track.artist,
      album: props.track.album
    })
    if (Array.isArray(r)) candidates.value = r
    else {
      candidates.value = r?.candidates || []
      if (r?.error) error.value = `检索失败：${r.message || r.error}`
    }
    if (!candidates.value.length && !error.value) error.value = '没有搜到候选封面，可以自己贴图片链接或选本地图片'
  } catch (e) {
    error.value = `检索失败：${String((e as Error)?.message || e).slice(0, 140)}`
  } finally {
    loading.value = false
  }
}

watch(
  () => [props.open, props.track?.id] as const,
  ([open]) => {
    if (!open) return
    manualUrl.value = ''
    error.value = ''
    candidates.value = []
    void search()
  }
)

async function pick(c: CoverCandidate) {
  if (!props.track) return
  busyId.value = `${c.source}-${c.sourceId || c.coverUrl}`
  try {
    const r = await window.yinxia.coverApply({ trackId: props.track.id, url: c.coverUrl, source: c.source })
    if (r?.row) emit('applied', r.row)
    else error.value = `应用失败：${r?.message || r?.error || '未知原因'}`
  } finally {
    busyId.value = ''
  }
}

async function applyManualUrl() {
  if (!props.track || !manualUrl.value.trim()) return
  busyId.value = 'manual'
  try {
    const r = await window.yinxia.coverApply({
      trackId: props.track.id,
      url: manualUrl.value.trim(),
      source: 'online'
    })
    if (r?.row) emit('applied', r.row)
    else error.value = `应用失败：${r?.message || r?.error || '地址无效'}`
  } finally {
    busyId.value = ''
  }
}

async function upload() {
  if (!props.track) return
  const r = await window.yinxia.coverUpload(props.track.id)
  if (r?.row) emit('applied', r.row)
  else if (r?.error) error.value = `导入失败：${r.message || r.error}`
}

async function clear() {
  if (!props.track) return
  const r = await window.yinxia.coverClear(props.track.id)
  if (r?.row) emit('applied', r.row)
}

function scoreClass(s: number) {
  return s >= 80 ? 'high' : s >= 60 ? 'mid' : 'low'
}
</script>

<template>
  <div v-if="open" class="cover-mask" @click.self="emit('close')">
    <div class="cover-dialog mo-dialog">
      <header class="cd-head">
        <div>
          <div class="cd-title">封面管理</div>
          <div class="cd-sub">{{ trackLabel }}</div>
        </div>
        <button class="cd-x" @click="emit('close')">✕</button>
      </header>

      <div class="cd-actions">
        <button class="btn ghost thin" :disabled="loading" @click="search">{{ loading ? '检索中…' : '重新检索' }}</button>
        <button class="btn ghost thin" @click="upload">选本地图片…</button>
        <button class="btn ghost thin" :disabled="!track?.cover" @click="clear">清除封面</button>
      </div>

      <div class="cd-manual">
        <input v-model="manualUrl" class="search" placeholder="或粘贴封面图片地址 https://…" @keyup.enter="applyManualUrl" />
        <button class="btn primary thin" :disabled="!manualUrl.trim() || busyId === 'manual'" @click="applyManualUrl">用这张</button>
      </div>

      <div v-if="error" class="cd-error">{{ error }}</div>

      <div class="cd-grid">
        <button
          v-for="c in candidates"
          :key="c.source + c.sourceId + c.coverUrl"
          class="cd-card"
          :disabled="!!busyId"
          :title="`${c.title} · ${c.artist} · ${c.album}`"
          @click="pick(c)"
        >
          <img :src="c.thumbUrl || c.coverUrl" alt="" loading="lazy" referrerpolicy="no-referrer" />
          <span class="cd-score" :class="scoreClass(c.score)">{{ c.score }}分 · {{ sourceLabel[c.source] || c.source }}</span>
          <span class="cd-name">{{ c.title }}</span>
          <span class="cd-meta">{{ c.artist }}<template v-if="c.album"> · {{ c.album }}</template></span>
        </button>
      </div>
      <div v-if="!candidates.length && !loading" class="cd-empty">没有候选。可以点「选本地图片…」，或在上面粘贴图片地址。</div>
    </div>
  </div>
</template>

<style scoped>
.cover-mask {
  position: fixed; inset: 0; z-index: 2600;
  background: rgba(8, 18, 38, 0.42);
  display: flex; align-items: center; justify-content: center;
  backdrop-filter: blur(3px);
}
.cover-dialog {
  width: min(760px, 92vw); max-height: 84vh; overflow: auto;
  background: var(--card); border-radius: 16px; border: 1px solid var(--line);
  box-shadow: var(--shadow-lg); padding: 18px 20px 20px;
}
.cd-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.cd-title { font-size: 16px; font-weight: 700; color: var(--primary-deep); }
.cd-sub { font-size: 12px; color: var(--text-muted); margin-top: 3px; }
.cd-x { border: 0; background: transparent; font-size: 16px; cursor: pointer; color: var(--text-muted); }
.cd-actions { display: flex; gap: 8px; margin: 14px 0 10px; flex-wrap: wrap; }
.cd-manual { display: flex; gap: 8px; margin-bottom: 12px; }
.cd-manual .search { flex: 1; max-width: none; }
.cd-error { color: #c0263f; font-size: 12px; margin-bottom: 10px; }
.cd-grid {
  display: grid; gap: 12px;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
}
.cd-card {
  display: flex; flex-direction: column; gap: 4px; padding: 8px;
  border: 1px solid var(--line); border-radius: 12px; background: var(--card);
  cursor: pointer; text-align: left;
}
.cd-card:hover { border-color: var(--primary); box-shadow: var(--shadow); }
.cd-card:disabled { opacity: 0.6; cursor: default; }
.cd-card img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 8px; background: var(--chip); }
.cd-score { font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 6px; width: fit-content; }
.cd-score.high { background: #e3f8ec; color: #12734a; }
.cd-score.mid { background: #fff4d6; color: #8a5b00; }
.cd-score.low { background: #fdeaea; color: #a32828; }
.cd-name { font-size: 12px; font-weight: 600; color: var(--ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cd-meta { font-size: 11px; color: var(--text-faint); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cd-empty { padding: 24px; text-align: center; color: var(--text-muted); font-size: 13px; }
</style>
