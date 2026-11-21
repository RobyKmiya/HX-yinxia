<!-- 音匣 · 转换中心（M5.1） -->
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useLibraryStore } from './stores/library'
import type { ConvertFormat, ConvertJob, ConvertOptions } from './types'

const store = useLibraryStore()

const formats = ref<Record<string, ConvertFormat>>({})
const target = ref('mp3')
const bitrate = ref<number | null>(null)
const useVbr = ref(false)
const bitDepth = ref<number | null>(null)
const sampleRate = ref<number | null>(null)
const channels = ref<number | null>(null)
const outDir = ref<string | null>(null)
const keepOriginal = ref(true)
const verify = ref(true)

const jobs = ref<ConvertJob[]>([])
const busy = ref(false)
const note = ref('')
const sourceMode = ref<'selected' | 'all'>('selected')
const allCount = ref(0)

const fmt = computed(() => formats.value[target.value])
const selectedCount = computed(() => store.selected.length)
const scopeCount = computed(() => (sourceMode.value === 'selected' ? selectedCount.value : allCount.value))

const runningCount = computed(() => jobs.value.filter((j) => j.status === 'running' || j.status === 'queued').length)

function onFormatChange() {
  const f = fmt.value
  if (!f) return
  bitrate.value = f.lossy ? f.defaultBitrate ?? f.bitrates[0] ?? null : null
  bitDepth.value = f.lossy ? null : f.defaultBitDepth ?? f.bitDepths[0] ?? null
  sampleRate.value = null
  useVbr.value = false
}

async function loadQueue() {
  jobs.value = await window.yinxia.convertQueue()
}

async function pickDir() {
  const d = await window.yinxia.convertPickDir()
  if (d) outDir.value = d
}

async function start() {
  if (busy.value) return
  // 「全部曲库」要走真实全量查询：列表 store 只有 2000 条上限，直接用它转全库会漏
  let ids: number[] = []
  if (sourceMode.value === 'selected') {
    ids = [...store.selected]
  } else {
    const r = await window.yinxia.listTracks({ limit: 100000 })
    ids = r.rows.map((x) => x.id)
  }
  if (!ids.length) {
    note.value = '先选中曲目（曲库里点行，或切到「全部曲库」）'
    return
  }
  const opts: ConvertOptions = {
    format: target.value,
    bitrate: bitrate.value,
    vbr: useVbr.value,
    bitDepth: bitDepth.value,
    sampleRate: sampleRate.value,
    channels: channels.value,
    outDir: outDir.value,
    keepOriginal: keepOriginal.value,
    verify: verify.value
  }
  busy.value = true
  const r = await window.yinxia.convertStart(ids, opts)
  busy.value = false
  note.value = `已排队 ${r.queued} 首${r.errors.length ? '；失败 ' + r.errors.length + '：' + r.errors[0] : ''}`
  await loadQueue()
}

async function cancel(job: ConvertJob) {
  await window.yinxia.convertCancel(job.dbId)
  await loadQueue()
}

async function clearFinished() {
  await window.yinxia.convertClearFinished()
  await loadQueue()
}

const pct = (j: ConvertJob) => Math.round((j.progress || 0) * 100)
const statusText: Record<string, string> = {
  queued: '排队中', running: '转换中', done: '完成', error: '失败', canceled: '已取消'
}
function sizeText(j: ConvertJob) {
  if (!j.size) return ''
  return (j.size / 1024 / 1024).toFixed(1) + 'MB'
}

onMounted(async () => {
  formats.value = await window.yinxia.convertFormats()
  onFormatChange()
  const total = await window.yinxia.listTracks({ limit: 1 })
  allCount.value = total.total || 0
  window.yinxia.onConvertProgress((job) => {
    const i = jobs.value.findIndex((x) => x.dbId === job.dbId)
    if (i >= 0) jobs.value[i] = { ...jobs.value[i], ...job }
    else jobs.value.unshift(job)
  })
  await loadQueue()
})
</script>

<template>
  <div class="convert-view">
    <div class="cv-head">
      <div>
        <div class="cv-title">转换中心</div>
        <div class="cv-sub">批量转码 · 元数据与封面一并迁移 · 无损目标自动回读校验</div>
      </div>
      <div class="cv-badge">M5.1</div>
    </div>

    <div class="cv-grid">
      <!-- 左：来源 -->
      <div class="cv-card">
        <div class="cv-card-title">曲目来源</div>
        <div class="cv-radio-row">
          <label class="cv-radio" :class="{ on: sourceMode === 'selected' }">
            <input type="radio" value="selected" v-model="sourceMode" />
            已选 {{ selectedCount }} 首
          </label>
          <label class="cv-radio" :class="{ on: sourceMode === 'all' }">
            <input type="radio" value="all" v-model="sourceMode" />
            全部曲库 {{ allCount }} 首
          </label>
        </div>
        <div class="cv-hint">在曲库里 Ctrl/Shift 多选后回来，即可批量转换。</div>

        <div class="cv-card-title" style="margin-top: 16px">输出</div>
        <div class="cv-row">
          <span class="cv-label">目录</span>
          <span class="cv-path">{{ outDir || '与原文件同目录' }}</span>
        </div>
        <div class="cv-row">
          <button class="btn ghost thin" @click="pickDir">选择目录…</button>
          <button v-if="outDir" class="btn ghost thin" @click="outDir = null">用原目录</button>
        </div>
        <label class="cv-check"><input type="checkbox" v-model="keepOriginal" /> 转换后保留原文件</label>
        <label class="cv-check"><input type="checkbox" v-model="verify" /> 无损目标回读校验（时长/位深/采样率）</label>
        <div v-if="!keepOriginal" class="cv-warn">原文件会进回收站（可从系统回收站还原），库内标记为失联。</div>
      </div>

      <!-- 中：目标格式与参数 -->
      <div class="cv-card">
        <div class="cv-card-title">目标格式</div>
        <div class="cv-formats">
          <button
            v-for="(f, key) in formats"
            :key="key"
            class="cv-fmt"
            :class="{ on: target === key }"
            @click="target = key; onFormatChange()"
          >
            <span class="cv-fmt-name">{{ f.label }}</span>
            <span class="cv-fmt-tag">{{ f.lossy ? '有损' : '无损' }}</span>
          </button>
        </div>

        <div class="cv-card-title" style="margin-top: 16px">参数</div>
        <div class="cv-row" v-if="fmt?.lossy && fmt.bitrates.length">
          <span class="cv-label">码率</span>
          <select class="cv-select" v-model.number="bitrate">
            <option v-for="b in fmt.bitrates" :key="b" :value="b">{{ b }} kbps</option>
          </select>
          <label v-if="fmt.vbr" class="cv-check inline">
            <input type="checkbox" v-model="useVbr" /> VBR 质量模式
          </label>
        </div>
        <div class="cv-row" v-if="!fmt?.lossy && fmt?.bitDepths.length">
          <span class="cv-label">位深</span>
          <select class="cv-select" v-model.number="bitDepth">
            <option v-for="b in fmt.bitDepths" :key="b" :value="b">{{ b }} bit</option>
          </select>
        </div>
        <div class="cv-row">
          <span class="cv-label">采样率</span>
          <select class="cv-select" v-model.number="sampleRate">
            <option :value="null">保持原始</option>
            <option v-for="s in fmt?.sampleRates || []" :key="s" :value="s">{{ (s / 1000).toFixed(1) }} kHz</option>
          </select>
        </div>
        <div class="cv-row">
          <span class="cv-label">声道</span>
          <select class="cv-select" v-model.number="channels">
            <option :value="null">保持原始</option>
            <option :value="2">立体声</option>
            <option :value="1">单声道</option>
          </select>
        </div>
        <div class="cv-hint">DSD/APE 只解不编：可以作为源，不能作为目标。</div>
      </div>
    </div>

    <div class="cv-actions">
      <button class="btn" :disabled="busy || !scopeCount" @click="start">
        开始转换 {{ scopeCount }} 首 → {{ fmt?.label }}
      </button>
      <span v-if="note" class="cv-note">{{ note }}</span>
      <span v-else-if="runningCount" class="cv-note">{{ runningCount }} 个任务进行中…</span>
      <button v-if="jobs.some(j => j.status !== 'running' && j.status !== 'queued')" class="btn ghost thin" @click="clearFinished">
        清理已结束
      </button>
    </div>

    <div class="cv-queue">
      <div class="cv-card-title">转换队列</div>
      <div v-if="!jobs.length" class="cv-empty">还没有任务。选好曲目和格式，点上面的按钮。</div>
      <div v-for="j in jobs" :key="j.dbId" class="cv-job">
        <div class="cv-job-main">
          <div class="cv-job-title">{{ j.title || j.input.split(/[\\/]/).pop() }}</div>
          <div class="cv-job-sub">
            {{ formats[j.format]?.label || j.format }} ·
            <span :class="'st-' + j.status">{{ statusText[j.status] }}</span>
            <span v-if="j.size"> · {{ sizeText(j) }}</span>
            <span v-if="j.verified" class="cv-ok"> · 已校验</span>
            <span v-if="j.problems && j.problems.length" class="cv-bad"> · {{ j.problems[0] }}</span>
            <span v-if="j.error" class="cv-bad"> · {{ j.error }}</span>
          </div>
        </div>
        <div class="cv-job-bar">
          <div class="cv-job-fill" :class="'f-' + j.status" :style="{ width: pct(j) + '%' }" />
        </div>
        <div class="cv-job-pct">{{ pct(j) }}%</div>
        <button
          v-if="j.status === 'running' || j.status === 'queued'"
          class="cv-job-x"
          @click="cancel(j)"
          title="取消"
        >✕</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.convert-view {
  padding: 14px 16px 18px;
  background: rgba(242, 247, 255, 0.95);
  border-radius: 16px;
  box-shadow: var(--shadow);
}
.cv-head { display: flex; align-items: flex-start; justify-content: space-between; margin-bottom: 12px; }
.cv-title { font-size: 18px; font-weight: 800; color: var(--primary-deep); }
.cv-sub { font-size: 12px; color: var(--text-muted); margin-top: 3px; }
.cv-badge {
  font-size: 11px; font-weight: 700; color: #fff; background: var(--grad);
  padding: 3px 10px; border-radius: 999px;
}
.cv-grid { display: grid; grid-template-columns: 1fr 1.25fr; gap: 14px; }
.cv-card {
  background: var(--card); border: 1px solid var(--line); border-radius: 14px;
  padding: 14px 16px; box-shadow: var(--shadow);
}
.cv-card-title { font-size: 13px; font-weight: 700; color: var(--primary-deep); margin-bottom: 9px; }
.cv-radio-row { display: flex; gap: 10px; }
.cv-radio {
  display: flex; align-items: center; gap: 6px; font-size: 13px; color: var(--ink);
  border: 1px solid var(--line); border-radius: 10px; padding: 7px 12px; cursor: pointer;
}
.cv-radio.on { border-color: var(--primary); background: var(--chip); color: var(--primary-deep); font-weight: 600; }
.cv-radio input { accent-color: var(--primary); }
.cv-hint { font-size: 11px; color: var(--text-faint); margin-top: 8px; }
.cv-warn { font-size: 11px; color: #b4552d; margin-top: 6px; }
.cv-row { display: flex; align-items: center; gap: 10px; margin-bottom: 9px; flex-wrap: wrap; }
.cv-label { font-size: 12px; color: var(--text-muted); width: 52px; }
.cv-path { font-size: 12px; color: var(--ink); word-break: break-all; flex: 1; }
.cv-select {
  font-size: 12px; padding: 5px 8px; border-radius: 8px; border: 1px solid var(--line);
  background: var(--row-hover); color: var(--ink); outline: none;
}
.cv-check { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--ink); margin-top: 8px; cursor: pointer; }
.cv-check.inline { margin-top: 0; margin-left: 4px; }
.cv-check input { accent-color: var(--primary); }
.cv-formats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.cv-fmt {
  display: flex; flex-direction: column; align-items: flex-start; gap: 2px;
  border: 1px solid var(--line); background: var(--row-hover); border-radius: 10px;
  padding: 8px 10px; cursor: pointer; text-align: left;
}
.cv-fmt.on { border-color: var(--primary); background: var(--chip); box-shadow: 0 0 0 2px rgba(30,111,255,.12); }
.cv-fmt-name { font-size: 12.5px; font-weight: 700; color: var(--primary-deep); }
.cv-fmt-tag { font-size: 10px; color: var(--text-faint); }
.cv-actions { display: flex; align-items: center; gap: 12px; margin: 14px 0 10px; }
.cv-note { font-size: 12px; color: var(--text-muted); }
.cv-queue {
  background: var(--card); border: 1px solid var(--line); border-radius: 14px;
  padding: 14px 16px; box-shadow: var(--shadow);
}
.cv-empty { font-size: 12px; color: var(--text-faint); padding: 8px 0; }
.cv-job { display: flex; align-items: center; gap: 10px; padding: 7px 0; border-top: 1px dashed var(--line); }
.cv-job:first-of-type { border-top: none; }
.cv-job-main { width: 34%; min-width: 160px; }
.cv-job-title { font-size: 12.5px; color: var(--ink); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cv-job-sub { font-size: 11px; color: var(--text-faint); margin-top: 2px; }
.cv-job-bar { flex: 1; height: 8px; background: var(--row-hover); border-radius: 99px; overflow: hidden; }
.cv-job-fill { height: 100%; background: var(--grad); transition: width .25s ease; }
.cv-job-fill.f-done { background: #2fbf71; }
.cv-job-fill.f-error { background: #e2604a; }
.cv-job-fill.f-canceled { background: #b9c6da; }
.cv-job-pct { font-size: 11px; color: var(--text-muted); width: 38px; text-align: right; }
.cv-job-x { border: none; background: transparent; color: var(--text-faintest); cursor: pointer; font-size: 13px; }
.st-done { color: #2fbf71; }
.st-error { color: #e2604a; }
.st-canceled { color: var(--text-faintest); }
.cv-ok { color: #2fbf71; }
.cv-bad { color: #b4552d; }
</style>
