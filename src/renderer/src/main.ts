import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import LyricWindow from './LyricWindow.vue'
import MiniWindow from './MiniWindow.vue'
import { useLibraryStore } from './stores/library'
import { usePlayerStore } from './stores/player'
import './style.css'

const pinia = createPinia()

if (location.hash === '#lyric-window') {
  // 桌面歌词窗（独立轻量应用）
  createApp(LyricWindow).mount('#app')
} else if (location.hash === '#mini-window') {
  // Mini 悬浮窗（独立轻量应用）
  createApp(MiniWindow).mount('#app')
} else {
  createApp(App).use(pinia).mount('#app')
  // CDP/测试钩子：矩阵验收驱动 store
  ;(window as any).__stores = {
    library: useLibraryStore(),
    player: usePlayerStore()
  }
}
