<script setup lang="ts">
// 桌面歌词窗：透明置顶，接收 sync/track/style 渲染；锁定=鼠标穿透
import { computed, onMounted, ref } from 'vue'
import { applyAppearance } from './theme'

interface LyricLine { t: number; d?: number; text: string; words?: { t: number; d: number; w: string }[] }

const style = ref({
  fontFamily: '微软雅黑', fontSize: 34, bold: true,
  colorIdle: '#BFD9FF', color1: '#1E6FFF', color2: '#00B4FF',
  outlineWidth: 3, outlineColor: '#FFFFFF',
  shadowDepth: 4, bgMode: 'bar', bgOpacity: 25,
  lines: 2, bilingual: true, posY: 88
})
const lyric = ref<{ kind: 'lrc' | 'word'; lines: LyricLine[]; offset: number; translation: { t: number; text: string }[] } | null>(null)
const track = ref({ trackId: 0, title: '', artist: '' })
const timeMs = ref(0)
const playing = ref(false)
const locked = ref(true)
const lastIndex = ref(-1)

const active = computed(() => {
  if (!lyric.value || !lyric.value.lines.length) return -1
  const t = timeMs.value + (lyric.value.offset || 0)
  const ls = lyric.value.lines
  let idx = -1
  for (let i = 0; i < ls.length; i++) {
    if (ls[i].t <= t) idx = i
    else break
  }
  if (idx >= 0) {
    const l = ls[idx]
    const end = l.d ? l.t + l.d : (ls[idx + 1]?.t ?? l.t + 60000)
    if (t > end + 1200) return -1 // 间奏
  }
  return idx
})
const activeText = computed(() => (active.value >= 0 ? lyric.value!.lines[active.value].text : ''))
const nextText = computed(() => {
  const ls = lyric.value?.lines
  if (!ls) return ''
  const i = active.value
  return i >= 0 && i + 1 < ls.length ? ls[i + 1].text : (ls.length ? ls[0].text : '')
})
const transText = computed(() => {
  if (!lyric.value?.translation?.length || active.value < 0) return ''
  const t = lyric.value.lines[active.value]?.t
  const hit = lyric.value.translation.filter((x) => x.t <= t!).pop()
  return hit ? hit.text : ''
})
// 逐字渐变进度（0-100）
const wordPct = computed(() => {
  if (lyric.value?.kind !== 'word' || active.value < 0) return 100
  const line = lyric.value.lines[active.value]
  if (!line.words || !line.d) return 100
  const t = timeMs.value + (lyric.value.offset || 0)
  const words = line.words
  let acc = 0
  for (const w of words) {
    const wEnd = w.t + w.d
    if (t <= w.t) return Math.round((acc / (line.d || 1)) * 100)
    if (t < wEnd) {
      acc += w.w.length * ((t - w.t) / (w.d || 1))
      return Math.round((acc / (words.reduce((s, x) => s + x.w.length, 0) || 1)) * 100)
    }
    acc += w.w.length
  }
  return 100
})

const cssVars = computed(() => ({
  '--lyr-font': `'${style.value.fontFamily}', 'Microsoft YaHei', sans-serif`,
  '--lyr-size': style.value.fontSize + 'px',
  '--lyr-weight': style.value.bold ? 800 : 400,
  '--lyr-idle': style.value.colorIdle,
  '--lyr-c1': style.value.color1,
  '--lyr-c2': style.value.color2,
  '--lyr-ow': style.value.outlineWidth + 'px',
  '--lyr-oc': style.value.outlineColor,
  '--lyr-shadow': style.value.shadowDepth + 'px',
  '--lyr-bg': style.value.bgMode === 'bar' ? `rgba(16,33,74,${style.value.bgOpacity / 100})` : 'transparent',
  '--lyr-top': style.value.posY + '%',
  '--lyr-pct': wordPct.value + '%'
}))

function lockLyric() {
  window.yinxia.lyricWindowLock(true)
}
function closeLyric() {
  window.yinxia.lyricWindowClose()
}

onMounted(() => {
  window.yinxia.onLyricStyle((s) => {
    style.value = { ...style.value, ...s }
  })
  window.yinxia.onAppearanceChanged((a) => {
    applyAppearance(a)
  })
  window.yinxia.onLyricTrack(async (p) => {
    track.value = p
    timeMs.value = 0
    lastIndex.value = -1
    lyric.value = await window.yinxia.lyricGet(p.trackId)
  })
  window.yinxia.onLyricSync((p) => {
    timeMs.value = p.timeMs
    playing.value = p.playing
  })
  window.yinxia.onLyricWindowState((s) => {
    locked.value = s.locked
  })
  window.yinxia.getSettings().then((s) => {
    if (s.lyricStyle) style.value = { ...style.value, ...s.lyricStyle }
    if (s.appearance) applyAppearance(s.appearance)
  })
})
</script>

<template>
  <div class="lyr-root" :class="{ locked }" :style="cssVars">
    <!-- 解锁态工具条：锁定 / 关闭 -->
    <div v-if="!locked" class="lyr-tools no-drag">
      <button class="lt-btn" title="锁定（鼠标穿透）" @click="lockLyric()">🔒</button>
      <button class="lt-btn" title="关闭桌面歌词" @click="closeLyric()">✕</button>
    </div>
    <div class="lyr-body">
      <div v-if="!lyric || !lyric.lines.length" class="lyr-idle">♪ {{ track.title || '音匣桌面歌词' }}</div>
      <template v-else>
        <div class="lyr-line lyr-cur">
          <span class="lyr-grad" :style="{ width: wordPct + '%' }">{{ activeText }}</span>
          <span class="lyr-idle-part">{{ activeText }}</span>
        </div>
        <div v-if="transText" class="lyr-line lyr-tr">{{ transText }}</div>
        <div v-else-if="style.lines >= 2 && nextText" class="lyr-line lyr-next">{{ nextText }}</div>
      </template>
    </div>
  </div>
</template>

<style>
html, body { background: transparent !important; overflow: hidden; }
.lyr-root {
  position: fixed; inset: 0;
  display: flex; flex-direction: column; justify-content: center;
  padding: 8px 28px;
  background: transparent;
  -webkit-app-region: no-drag;
}
.lyr-root:not(.locked) { outline: 2px dashed rgba(30,111,255,.35); outline-offset: -4px; }
.lyr-tools {
  position: absolute; right: 8px; top: 8px; z-index: 9;
  display: flex; gap: 6px;
}
.lt-btn {
  width: 30px; height: 30px; border-radius: 8px; border: 1px solid rgba(255,255,255,.4);
  background: rgba(16,33,74,.6); color: #fff; cursor: pointer; font-size: 14px;
}
.lt-btn:hover { background: rgba(30,111,255,.8); }
.lyr-body {
  background: var(--lyr-bg);
  border-radius: 12px;
  padding: 10px 18px;
  text-align: center;
  font-family: var(--lyr-font);
}
.lyr-line {
  font-size: var(--lyr-size);
  font-weight: var(--lyr-weight);
  line-height: 1.35;
  white-space: nowrap;
}
/* 卡拉OK：双层文字 + 渐变裁剪宽度 */
.lyr-cur { position: relative; display: inline-block; }
.lyr-idle-part { color: var(--lyr-idle); }
.lyr-grad {
  position: absolute; left: 0; top: 0; overflow: hidden; white-space: nowrap;
  color: transparent;
  background: linear-gradient(90deg, var(--lyr-c1), var(--lyr-c2));
  -webkit-background-clip: text;
  background-clip: text;
}
.lyr-cur, .lyr-tr, .lyr-next, .lyr-idle {
  text-shadow: 0 0 calc(var(--lyr-shadow)) rgba(15,61,145,.55),
               0 0 1px var(--lyr-oc), 0 0 2px var(--lyr-oc);
}
.lyr-tr { font-size: calc(var(--lyr-size) * 0.62); color: var(--lyr-idle); margin-top: 2px; }
.lyr-next { font-size: calc(var(--lyr-size) * 0.8); color: var(--lyr-idle); margin-top: 4px; }
.lyr-idle { color: var(--lyr-idle); font-size: calc(var(--lyr-size) * 0.7); }
</style>
