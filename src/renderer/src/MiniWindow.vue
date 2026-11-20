<script setup lang="ts">
// Mini 悬浮窗：手动窗口拖动（不走 CSS app-region，事件全可控）+ 右键原生菜单
import { computed, onMounted, onUnmounted, ref } from 'vue'

const state = ref({
  trackId: 0, title: '', artist: '', cover: '',
  position: 0, duration: 0, playing: false, favorite: false
})
const folded = ref(false)
const bg = ref({ mode: 'gradient', gradientId: 'g1', imagePath: '', blur: 0, dim: 0, opacity: 100 })

const GRADIENTS: Record<string, string> = {
  g1: 'linear-gradient(135deg,#1E6FFF,#7FC4FF)',
  g2: 'linear-gradient(135deg,#0F3D91,#1E6FFF)',
  g3: 'linear-gradient(135deg,#1E6FFF,#00B4FF)',
  g4: 'linear-gradient(135deg,#7FC4FF,#F2F7FF)',
  g5: 'linear-gradient(135deg,#00B4FF,#7FC4FF)',
  g6: 'linear-gradient(135deg,#10214A,#0F3D91)'
}
const coverBg = computed(() => {
  if (state.value.cover) return `url('file:///${encodeURI(state.value.cover.replace(/\\/g, '/')).replace(/#/g, '%23')}') center/cover`
  return GRADIENTS[bg.value.gradientId] || GRADIENTS.g1
})
const mainBg = computed(() => {
  if (bg.value.mode === 'image' && bg.value.imagePath) {
    return `url('file:///${encodeURI(bg.value.imagePath.replace(/\\/g, '/')).replace(/#/g, '%23')}') center/cover`
  }
  return GRADIENTS[bg.value.gradientId] || GRADIENTS.g1
})
const pct = computed(() => {
  if (!state.value.duration) return 0
  return Math.min(1, state.value.position / state.value.duration)
})

function act(a: string) {
  window.yinxia.sendMiniAction(a)
}
function toggleFold() {
  window.yinxia.miniSetFolded(!folded.value)
}
function restoreMain() {
  window.yinxia.restoreMain()
}

// ---- 手动拖动 ----
let dragging = false
let sx = 0
let sy = 0
function onDragStart(e: MouseEvent) {
  if ((e.target as HTMLElement).closest('.no-drag')) return
  dragging = true
  sx = e.screenX
  sy = e.screenY
  void window.yinxia.miniDragStart()
  e.preventDefault()
}
function onDragMove(e: MouseEvent) {
  if (!dragging) return
  void window.yinxia.miniMove(Math.round(e.screenX - sx), Math.round(e.screenY - sy))
}
function onDragEnd() {
  if (!dragging) return
  dragging = false
  void window.yinxia.miniDragEnd()
}
function onCtx(e: MouseEvent) {
  e.preventDefault()
  void window.yinxia.miniMenu({ x: e.clientX, y: e.clientY })
}

onMounted(async () => {
  window.addEventListener('mousemove', onDragMove)
  window.addEventListener('mouseup', onDragEnd)
  window.yinxia.onMiniState((s) => {
    state.value = { ...state.value, ...s }
  })
  window.yinxia.onMiniFolded((f) => {
    folded.value = f
  })
  window.yinxia.onBackgroundChanged((b) => {
    bg.value = { ...bg.value, ...b }
  })
  const s = await window.yinxia.getSettings()
  if (s.background) bg.value = { ...bg.value, ...s.background }
})
onUnmounted(() => {
  window.removeEventListener('mousemove', onDragMove)
  window.removeEventListener('mouseup', onDragEnd)
})
</script>

<template>
  <div class="mini-root" :class="{ folded }" :style="{ background: mainBg }" @mousedown="onDragStart" @contextmenu="onCtx">
    <div class="mini-dim" />
    <template v-if="!folded">
      <div class="mini-cover no-drag" :style="{ background: coverBg }" title="双击回主窗" @dblclick="restoreMain" />
      <div class="mini-mid">
        <div class="mini-title">{{ state.title || '音匣' }}</div>
        <div class="mini-artist">{{ state.artist || (state.playing ? '播放中' : '已暂停') }}</div>
        <div class="mini-bar"><div class="mini-fill" :style="{ width: pct * 100 + '%' }" /></div>
      </div>
      <div class="mini-ctl no-drag">
        <span class="m-act" @click="act('prev')">⏮</span>
        <span class="m-play" @click="act('toggle')">{{ state.playing ? '⏸' : '▶' }}</span>
        <span class="m-act" @click="act('next')">⏭</span>
        <span class="m-act m-fav" :class="{ on: state.favorite }" @click="act('fav')">♥</span>
        <span class="m-fold" title="折叠" @click="toggleFold">➜</span>
      </div>
    </template>
    <template v-else>
      <div class="mini-circle no-drag" :style="{ background: coverBg }" title="单击展开 · 双击回主窗 · 右键菜单"
        @click="toggleFold" @dblclick="restoreMain">
        <svg viewBox="0 0 64 64" class="mini-ring">
          <circle cx="32" cy="32" r="29" fill="none" stroke="rgba(255,255,255,.85)" stroke-width="3"
            :stroke-dasharray="2 * Math.PI * 29" :stroke-dashoffset="2 * Math.PI * 29 * (1 - pct)"
            stroke-linecap="round" transform="rotate(-90 32 32)" />
        </svg>
      </div>
    </template>
  </div>
</template>

<style>
html, body { background: transparent !important; overflow: hidden; user-select: none; }
.mini-root {
  position: fixed; inset: 0;
  border-radius: 14px; overflow: hidden;
  color: #fff; font-family: 'Microsoft YaHei', sans-serif;
  background-size: cover !important;
  cursor: move;
}
.mini-dim { position: absolute; inset: 0; background: rgba(16,33,74,.35); }
.mini-root.folded { border-radius: 50%; }
.no-drag { cursor: pointer; }
.mini-cover {
  position: absolute; left: 8px; top: 8px; width: 80px; height: 80px;
  border-radius: 10px; background-size: cover !important;
  box-shadow: 0 2px 8px rgba(16,33,74,.4);
}
.mini-mid { position: absolute; left: 98px; top: 12px; right: 108px; }
.mini-title { font-size: 13px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mini-artist { font-size: 11px; opacity: .8; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.mini-bar { height: 4px; background: rgba(255,255,255,.25); border-radius: 2px; margin-top: 8px; }
.mini-fill { height: 100%; background: #fff; border-radius: 2px; }
.mini-ctl {
  position: absolute; right: 10px; top: 0; height: 100%;
  display: flex; align-items: center; gap: 8px;
}
.m-act, .m-play, .m-fold { cursor: pointer; font-size: 16px; opacity: .9; }
.m-act:hover, .m-play:hover, .m-fold:hover { opacity: 1; }
.m-play {
  width: 34px; height: 34px; border-radius: 50%; background: rgba(255,255,255,.9);
  color: #1E6FFF; font-size: 14px;
  display: flex; align-items: center; justify-content: center;
}
.m-fav.on { color: #ffd0e0; }
.m-fold { font-size: 13px; }
.mini-circle {
  position: absolute; inset: 4px; border-radius: 50%;
  background-size: cover !important;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 2px 10px rgba(16,33,74,.45);
}
.mini-circle::before { content: '♪'; color: #fff; font-size: 22px; position: absolute; }
.mini-ring { position: absolute; inset: 0; pointer-events: none; }
</style>
