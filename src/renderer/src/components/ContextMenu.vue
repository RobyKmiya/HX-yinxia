<script setup lang="ts">
// 音匣 · 通用右键菜单（0.5.0）
// 曲目行 / 文件夹行 / 封面卡共用一套：只传 items，不在各处重复写定位与关闭逻辑。
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'

export interface MenuItem {
  label?: string
  hint?: string
  danger?: boolean
  disabled?: boolean
  sep?: boolean
  action?: () => void | Promise<void>
}

const props = defineProps<{ open: boolean; x: number; y: number; items: MenuItem[] }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const el = ref<HTMLElement | null>(null)
const pos = ref({ x: 0, y: 0 })

const visible = computed(() => props.open && props.items.length > 0)

watch(
  () => [props.open, props.x, props.y] as const,
  async ([open]) => {
    if (!open) return
    pos.value = { x: props.x, y: props.y }
    await nextTick()
    const box = el.value?.getBoundingClientRect()
    if (!box) return
    const maxX = window.innerWidth - box.width - 8
    const maxY = window.innerHeight - box.height - 8
    pos.value = {
      x: Math.max(8, Math.min(props.x, maxX)),
      y: Math.max(8, Math.min(props.y, maxY))
    }
  },
  { immediate: true }
)

function run(item: MenuItem) {
  if (item.disabled || item.sep) return
  emit('close')
  void item.action?.()
}
function onDocDown(e: MouseEvent) {
  if (visible.value && el.value && !el.value.contains(e.target as Node)) emit('close')
}
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
}
document.addEventListener('mousedown', onDocDown, true)
document.addEventListener('keydown', onKey, true)
window.addEventListener('blur', () => emit('close'))
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocDown, true)
  document.removeEventListener('keydown', onKey, true)
})
</script>

<template>
  <div
    v-if="visible"
    ref="el"
    class="ctx-menu mo-dialog"
    :style="{ left: pos.x + 'px', top: pos.y + 'px' }"
    @contextmenu.prevent
  >
    <template v-for="(item, i) in items" :key="i">
      <div v-if="item.sep" class="ctx-sep" />
      <button
        v-else
        class="ctx-item"
        :class="{ danger: item.danger, disabled: item.disabled }"
        :disabled="item.disabled"
        @click.stop="run(item)"
      >
        <span class="ctx-label">{{ item.label }}</span>
        <span v-if="item.hint" class="ctx-hint">{{ item.hint }}</span>
      </button>
    </template>
  </div>
</template>

<style scoped>
.ctx-menu {
  position: fixed;
  z-index: 3000;
  min-width: 190px;
  padding: 6px;
  border-radius: 12px;
  background: var(--card);
  border: 1px solid var(--line);
  box-shadow: var(--shadow-lg);
  backdrop-filter: blur(12px);
}
.ctx-item {
  display: flex;
  align-items: baseline;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--ink);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.ctx-item:hover { background: var(--row-hover); }
.ctx-item.danger { color: #c0263f; }
.ctx-item.danger:hover { background: rgba(192, 38, 63, 0.1); }
.ctx-item.disabled { opacity: 0.45; cursor: default; }
.ctx-hint { margin-left: auto; font-size: 11px; color: var(--text-faintest); }
.ctx-sep { height: 1px; margin: 4px 6px; background: var(--line-soft); }
</style>
