// 音匣 · 动效入口（0.5.0）
// 目的：把「入场/过渡动画」收敛成可替换的一层，方便 MiniMax M4 的设计动画直接接入。
//
// 替换方式（三选一，都不需要改组件代码）：
//   1. 直接改 motion-pack.css 的 token 与 @keyframes（最简单）；
//   2. 运行期调用 window.yinxiaMotion.register({ id, name, css }) 注入一套新 CSS，
//      再用 setPack(id) 切换（css 里重定义 --mo-* 与 mo-* keyframes 即可）；
//   3. 设置里 appearance.motionPack 指向注册过的包名，重启后自动生效。
import './motion-pack.css'

export type MotionMode = 'full' | 'reduced' | 'off'

export interface MotionPack {
  id: string
  name: string
  /** 覆盖变量与 keyframes 的 CSS 文本（同一份即可，作用域为 :root/html） */
  css: string
}

const registry = new Map<string, MotionPack>()
registry.set('classic', { id: 'classic', name: '默认（轻滑动淡入）', css: '' })

let styleEl: HTMLStyleElement | null = null
let currentPack = 'classic'

function ensureStyle(): HTMLStyleElement {
  if (styleEl && styleEl.isConnected) return styleEl
  styleEl = document.createElement('style')
  styleEl.id = 'yx-motion-pack'
  document.head.appendChild(styleEl)
  return styleEl
}

export function registerMotionPack(pack: MotionPack): void {
  if (!pack || !pack.id) return
  registry.set(pack.id, pack)
}

export function listMotionPacks(): { id: string; name: string }[] {
  return [...registry.values()].map((p) => ({ id: p.id, name: p.name }))
}

export function setMotionPack(id: string): boolean {
  const pack = registry.get(id)
  if (!pack) return false
  currentPack = id
  document.documentElement.dataset.motionPack = id
  ensureStyle().textContent = pack.css || ''
  return true
}

/** 应用外观时调用：动效档位 + 动效包 */
export function applyMotion(mode: MotionMode | undefined, packId?: string): void {
  document.documentElement.dataset.motion = mode || 'full'
  if (packId) setMotionPack(packId)
}

/** M4 接入点：window.yinxiaMotion.{register,setPack,list,current} */
export function installMotionBridge(): void {
  ;(window as any).yinxiaMotion = {
    register: (pack: MotionPack) => registerMotionPack(pack),
    setPack: (id: string) => setMotionPack(id),
    list: () => listMotionPacks(),
    current: () => currentPack
  }
}
