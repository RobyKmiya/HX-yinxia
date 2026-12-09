// 音匣 · 主题引擎（0.4.0 观感升级）
// 8 套主题 = 完整语义变量组；html[data-theme] 切换；View Transitions 圆形扩散过渡。
// 铁律：每套主题的 vars 必须含全部 REQUIRED_TOKENS（scripts/test-theme.mjs 会校验），
// 且 style.css :root 的默认值必须与 bluewhite 主题逐值一致（防止两处漂移）。
//
// token 语义（对应 style.css 的用点）：
//   primary/primary-deep/primary-light/accent —— 主色三阶 + 点缀色
//   ink/text-sub/text-muted/text-faint/text-faintest —— 文字五级
//   bg/card —— 底色与卡面；surface-glass —— 玻璃层基色（半透明）；topbar —— 顶栏底
//   line/line-soft —— 描边两阶；row-hover/chip/sel-row/sel-row-hover —— 交互面
//   shadow/shadow-lg —— 阴影两档；grad —— 主渐变；on-primary —— 主色底上的文字色
//   scroll-thumb —— 滚动条；fav/fav-idle/star —— 收藏/评分；dim-base —— 背景暗化层基色
//   eq-track —— 均衡器滑轨

export interface ThemeVars {
  [k: string]: string
}

export interface Theme {
  name: string
  dark: boolean
  /** 签名渐变（GRADIENTS 的键；切主题时背景为渐变模式会自动跟随） */
  signature: string
  vars: ThemeVars
}

const REQUIRED_TOKENS = [
  'primary', 'primary-deep', 'primary-light', 'accent',
  'ink', 'text-sub', 'text-muted', 'text-faint', 'text-faintest',
  'bg', 'card', 'surface-glass', 'topbar',
  'line', 'line-soft', 'row-hover', 'chip', 'sel-row', 'sel-row-hover',
  'shadow', 'shadow-lg', 'grad', 'on-primary',
  'scroll-thumb', 'fav', 'fav-idle', 'star', 'dim-base', 'eq-track'
] as const

/** 帮助函数：从主色派生统一结构的变量组（保证 8 套主题结构一致、好维护） */
function palette(o: {
  primary: string
  deep: string
  light: string
  accent: string
  ink: string
  sub: string
  muted: string
  faint: string
  faintest: string
  bg: string
  card: string
  glass: string
  topbar: string
  line: string
  lineSoft: string
  rowHover: string
  chip: string
  selRow: string
  selRowHover: string
  shadow: string
  shadowLg: string
  grad: string
  onPrimary: string
  scroll: string
  fav: string
  favIdle: string
  star: string
  dimBase: string
  eqTrack: string
}): ThemeVars {
  return {
    'primary': o.primary,
    'primary-deep': o.deep,
    'primary-light': o.light,
    'accent': o.accent,
    'ink': o.ink,
    'text-sub': o.sub,
    'text-muted': o.muted,
    'text-faint': o.faint,
    'text-faintest': o.faintest,
    'bg': o.bg,
    'card': o.card,
    'surface-glass': o.glass,
    'topbar': o.topbar,
    'line': o.line,
    'line-soft': o.lineSoft,
    'row-hover': o.rowHover,
    'chip': o.chip,
    'sel-row': o.selRow,
    'sel-row-hover': o.selRowHover,
    'shadow': o.shadow,
    'shadow-lg': o.shadowLg,
    'grad': o.grad,
    'on-primary': o.onPrimary,
    'scroll-thumb': o.scroll,
    'fav': o.fav,
    'fav-idle': o.favIdle,
    'star': o.star,
    'dim-base': o.dimBase,
    'eq-track': o.eqTrack
  }
}

export const THEMES: Record<string, Theme> = {
  bluewhite: {
    name: '蓝白',
    dark: false,
    signature: 'g1',
    vars: palette({
      primary: '#1e6fff', deep: '#0f3d91', light: '#7fc4ff', accent: '#00b4ff',
      ink: '#10214a', sub: '#5f7ab0', muted: '#6c86b8', faint: '#8aa3cd', faintest: '#9db4d8',
      bg: '#f2f7ff', card: '#ffffff', glass: 'rgba(255,255,255,0.62)', topbar: 'rgba(255,255,255,0.78)',
      line: '#dce9fb', lineSoft: '#e7f0fc', rowHover: '#eaf3ff', chip: '#e3eeff',
      selRow: '#dcebff', selRowHover: '#d0e4ff',
      shadow: '0 4px 16px rgba(30,111,255,0.12)', shadowLg: '0 12px 40px rgba(30,111,255,0.25)',
      grad: 'linear-gradient(135deg,#1e6fff 0%,#7fc4ff 100%)', onPrimary: '#ffffff',
      scroll: '#c4d9f7', fav: '#ff5f8f', favIdle: '#c3d6f2', star: '#f5b301',
      dimBase: 'rgba(10,20,45,1)', eqTrack: '#eef5ff'
    })
  },
  sakura: {
    name: '樱雪',
    dark: false,
    signature: 'g7',
    vars: palette({
      primary: '#ff7fa8', deep: '#c2446e', light: '#ffc2d6', accent: '#ff9ec4',
      ink: '#4a2233', sub: '#a06f85', muted: '#b0899c', faint: '#c9a3b4', faintest: '#ddbccb',
      bg: '#fff7fa', card: '#ffffff', glass: 'rgba(255,255,255,0.62)', topbar: 'rgba(255,255,255,0.78)',
      line: '#fbdce8', lineSoft: '#fde9f0', rowHover: '#fdeef4', chip: '#fce1eb',
      selRow: '#f9d2e0', selRowHover: '#f6c3d5',
      shadow: '0 4px 16px rgba(255,127,168,0.14)', shadowLg: '0 12px 40px rgba(255,127,168,0.28)',
      grad: 'linear-gradient(135deg,#ff7fa8 0%,#ffc2d6 100%)', onPrimary: '#ffffff',
      scroll: '#f3bed1', fav: '#ff5f8f', favIdle: '#f3c3d3', star: '#f5b301',
      dimBase: 'rgba(74,34,51,1)', eqTrack: '#fdeef4'
    })
  },
  mint: {
    name: '薄荷',
    dark: false,
    signature: 'g8',
    vars: palette({
      primary: '#00b894', deep: '#007a63', light: '#7bedd6', accent: '#55e6c1',
      ink: '#123f36', sub: '#5a847b', muted: '#6d968d', faint: '#8fb3ab', faintest: '#b0cfc8',
      bg: '#f0faf7', card: '#ffffff', glass: 'rgba(255,255,255,0.62)', topbar: 'rgba(255,255,255,0.78)',
      line: '#d2ecdf', lineSoft: '#e2f4ea', rowHover: '#e6f7ef', chip: '#d8f2e6',
      selRow: '#c6ecdb', selRowHover: '#b4e6d0',
      shadow: '0 4px 16px rgba(0,184,148,0.14)', shadowLg: '0 12px 40px rgba(0,184,148,0.26)',
      grad: 'linear-gradient(135deg,#00b894 0%,#7bedd6 100%)', onPrimary: '#ffffff',
      scroll: '#b5e4d4', fav: '#ff5f8f', favIdle: '#bfe0d5', star: '#f5b301',
      dimBase: 'rgba(18,63,54,1)', eqTrack: '#e6f7ef'
    })
  },
  violet: {
    name: '暮山紫',
    dark: false,
    signature: 'g9',
    vars: palette({
      primary: '#7c5cff', deep: '#4b34b8', light: '#b8a6ff', accent: '#9d8bff',
      ink: '#241d4d', sub: '#6a62a0', muted: '#7d76b0', faint: '#a29bcd', faintest: '#c0bade',
      bg: '#f6f4ff', card: '#ffffff', glass: 'rgba(255,255,255,0.62)', topbar: 'rgba(255,255,255,0.78)',
      line: '#e2dcfb', lineSoft: '#ece8fd', rowHover: '#efeaff', chip: '#e6dfff',
      selRow: '#dcd2ff', selRowHover: '#cfc2ff',
      shadow: '0 4px 16px rgba(124,92,255,0.15)', shadowLg: '0 12px 40px rgba(124,92,255,0.28)',
      grad: 'linear-gradient(135deg,#7c5cff 0%,#b8a6ff 100%)', onPrimary: '#ffffff',
      scroll: '#cfc3f5', fav: '#ff5f8f', favIdle: '#d4cbf0', star: '#f5b301',
      dimBase: 'rgba(36,29,77,1)', eqTrack: '#efeaff'
    })
  },
  sunset: {
    name: '落日橘',
    dark: false,
    signature: 'g10',
    vars: palette({
      primary: '#ff7a45', deep: '#c24a1e', light: '#ffb35c', accent: '#ff9a62',
      ink: '#4d2716', sub: '#a5775c', muted: '#b98c72', faint: '#d1a68f', faintest: '#e6c6b2',
      bg: '#fff8f2', card: '#ffffff', glass: 'rgba(255,255,255,0.62)', topbar: 'rgba(255,255,255,0.78)',
      line: '#fbe3d0', lineSoft: '#fdece0', rowHover: '#fdf0e4', chip: '#fbe4d2',
      selRow: '#f9d5bc', selRowHover: '#f6c8a8',
      shadow: '0 4px 16px rgba(255,122,69,0.16)', shadowLg: '0 12px 40px rgba(255,122,69,0.3)',
      grad: 'linear-gradient(135deg,#ff7a45 0%,#ffb35c 100%)', onPrimary: '#ffffff',
      scroll: '#f3c8a8', fav: '#ff5f8f', favIdle: '#eccab4', star: '#f5b301',
      dimBase: 'rgba(77,39,22,1)', eqTrack: '#fdf0e4'
    })
  },
  teal: {
    name: '松石',
    dark: false,
    signature: 'g11',
    vars: palette({
      primary: '#0fb9b1', deep: '#0a7e78', light: '#7bedd6', accent: '#34d1c5',
      ink: '#0e3d3a', sub: '#568a86', muted: '#699c98', faint: '#8fb8b5', faintest: '#b0cfcc',
      bg: '#effbf9', card: '#ffffff', glass: 'rgba(255,255,255,0.62)', topbar: 'rgba(255,255,255,0.78)',
      line: '#d0edea', lineSoft: '#e0f4f2', rowHover: '#e3f7f5', chip: '#d5f1ee',
      selRow: '#c2ebe7', selRowHover: '#afe3de',
      shadow: '0 4px 16px rgba(15,185,177,0.15)', shadowLg: '0 12px 40px rgba(15,185,177,0.28)',
      grad: 'linear-gradient(135deg,#0fb9b1 0%,#7bedd6 100%)', onPrimary: '#ffffff',
      scroll: '#b3e2de', fav: '#ff5f8f', favIdle: '#c2ddd9', star: '#f5b301',
      dimBase: 'rgba(14,61,58,1)', eqTrack: '#e3f7f5'
    })
  },
  midnight: {
    name: '暗夜·蓝',
    dark: true,
    signature: 'g12',
    vars: palette({
      primary: '#4d8dff', deep: '#a8c7ff', light: '#7cb0ff', accent: '#62c0ff',
      ink: '#e8eefb', sub: '#93a4c4', muted: '#7c8fb2', faint: '#5f7398', faintest: '#475878',
      bg: '#0b1220', card: '#131c2e', glass: 'rgba(19,28,46,0.66)', topbar: 'rgba(15,22,38,0.72)',
      line: '#24314a', lineSoft: '#1c2840', rowHover: '#1a2438', chip: '#1e2a42',
      selRow: '#243354', selRowHover: '#2b3d64',
      shadow: '0 4px 16px rgba(0,0,0,0.35)', shadowLg: '0 12px 40px rgba(0,0,0,0.5)',
      grad: 'linear-gradient(135deg,#2c5cc5 0%,#4d8dff 100%)', onPrimary: '#ffffff',
      scroll: '#2b3a56', fav: '#ff7a9d', favIdle: '#3a4a6b', star: '#f0b429',
      dimBase: 'rgba(2,6,14,1)', eqTrack: '#1a2438'
    })
  },
  aurum: {
    name: '暗夜·鎏金',
    dark: true,
    signature: 'g13',
    vars: palette({
      primary: '#d4a94e', deep: '#eecf8a', light: '#eccf8e', accent: '#c9b03c',
      ink: '#f3ecdd', sub: '#a89a7c', muted: '#8f8268', faint: '#6f6552', faintest: '#544c3e',
      bg: '#121212', card: '#1b1913', glass: 'rgba(27,25,19,0.68)', topbar: 'rgba(20,18,14,0.75)',
      line: '#332e1f', lineSoft: '#282417', rowHover: '#262214', chip: '#2e2a18',
      selRow: '#3a3420', selRowHover: '#453d24',
      shadow: '0 4px 16px rgba(0,0,0,0.4)', shadowLg: '0 12px 40px rgba(0,0,0,0.55)',
      grad: 'linear-gradient(135deg,#9c7726 0%,#d4a94e 100%)', onPrimary: '#171310',
      scroll: '#3d3722', fav: '#ff7a9d', favIdle: '#4a4231', star: '#f0b429',
      dimBase: 'rgba(0,0,0,1)', eqTrack: '#262214'
    })
  }
}

/** 统一渐变表：g1~g6 保持与旧版逐字节一致（老设置兼容），g7+ 为各主题签名渐变 */
export const GRADIENTS: Record<string, string> = {
  g1: 'linear-gradient(135deg,#1E6FFF 0%,#7FC4FF 100%)',
  g2: 'linear-gradient(135deg,#0F3D91 0%,#1E6FFF 100%)',
  g3: 'linear-gradient(135deg,#1E6FFF 0%,#00B4FF 100%)',
  g4: 'linear-gradient(135deg,#7FC4FF 0%,#F2F7FF 100%)',
  g5: 'linear-gradient(135deg,#00B4FF 0%,#7FC4FF 100%)',
  g6: 'linear-gradient(135deg,#10214A 0%,#0F3D91 100%)',
  g7: 'linear-gradient(135deg,#FF7FA8 0%,#FFC2D6 60%,#FFF0F5 100%)',
  g8: 'linear-gradient(135deg,#00B894 0%,#7BEDD6 60%,#EFFBF7 100%)',
  g9: 'linear-gradient(135deg,#4B34B8 0%,#7C5CFF 60%,#C9B8FF 100%)',
  g10: 'linear-gradient(135deg,#C24A1E 0%,#FF7A45 55%,#FFC98A 100%)',
  g11: 'linear-gradient(135deg,#0A7E78 0%,#0FB9B1 55%,#8FE8E0 100%)',
  g12: 'linear-gradient(135deg,#0B1220 0%,#2C5CC5 65%,#4D8DFF 100%)',
  g13: 'linear-gradient(135deg,#0D0B06 0%,#6B511C 55%,#D4A94E 100%)'
}

/** 流动渐变（动态背景）预设：CSS 类名 → 展示色（渐变本体在 style.css 的 keyframes 里） */
export const LIVE_BGS: Record<string, { name: string; swatch: string }> = {
  aurora: { name: '极光', swatch: 'linear-gradient(135deg,#2bd4d4,#4d8dff,#9d5cff)' },
  glow: { name: '霞光', swatch: 'linear-gradient(135deg,#ff9a62,#ff5f8f,#b39dff)' },
  abyss: { name: '深海', swatch: 'linear-gradient(135deg,#0f3d91,#0fb9b1,#123f36)' }
}

export type MotionMode = 'full' | 'reduced' | 'off'

export interface Appearance {
  themeId: string
  glass: boolean
  motion: MotionMode
  acrylic: boolean
  /** 0.5.0：动效包（M4 入场动画可直接注册后在这里切换） */
  motionPack?: string
}

export const DEFAULT_APPEARANCE: Appearance = {
  themeId: 'bluewhite', glass: true, motion: 'full', acrylic: false, motionPack: 'classic'
}

let currentMotion: MotionMode = 'full'

/** 系统偏好降档：用户显式选择优先 */
export function resolveMotion(user: MotionMode | undefined): MotionMode {
  if (user) return user
  try {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 'reduced'
  } catch { /* 非 DOM 环境忽略 */ }
  return 'full'
}

function setVars(vars: ThemeVars) {
  const root = document.documentElement
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(`--${k}`, v)
}

/**
 * 应用主题。motion==='full' 且浏览器支持时走 View Transitions 圆形扩散
 * （origin = 触发点击的色卡中心，CSS 像素坐标）。
 */
export function applyTheme(themeId: string, opts?: { originX?: number; originY?: number; motion?: MotionMode }) {
  const theme = THEMES[themeId] || THEMES.bluewhite
  const motion = opts?.motion ?? currentMotion
  const run = () => {
    document.documentElement.dataset.theme = themeId
    setVars(theme.vars)
  }
  const vt = (document as any).startViewTransition
  if (motion === 'full' && typeof vt === 'function') {
    const x = opts?.originX ?? window.innerWidth / 2
    const y = opts?.originY ?? window.innerHeight / 2
    const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))
    const trans = vt.call(document, run)
    void trans.ready.then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 480, easing: 'ease-in-out', pseudoElement: '::view-transition-new(root)' }
      )
    }).catch(() => { /* 快照失败不致命 */ })
  } else {
    run()
  }
}

/** 应用整套外观（主题 + 玻璃 + 动效 + 亚克力）。App.vue 与 Mini/Lyric 窗共用入口。 */
export function applyAppearance(appearance: Partial<Appearance> | undefined) {
  const a = { ...DEFAULT_APPEARANCE, ...(appearance || {}) }
  currentMotion = resolveMotion(a.motion)
  const root = document.documentElement
  root.dataset.glass = a.glass ? 'on' : 'off'
  root.dataset.motion = currentMotion
  root.dataset.acrylic = a.acrylic ? 'on' : 'off'
  applyTheme(a.themeId, { motion: currentMotion })
}
