// 主题引擎单测（0.4.0）：THEMES 完整性 / GRADIENTS 兼容 / settings 默认值 / style.css 变量收编
// 用法: node scripts/test-theme.mjs
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
// theme.ts 是 TS——用 esbuild 风格的简易剥离（去类型标注）后在 vm 里执行太脆，
// 改用 node:typescript? 没有。直接正则提取 THEMES/GRADIENTS 字面量做数据校验，
// 行为（applyTheme）由 CDP live 测试覆盖。
let pass = 0, fail = 0
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log('  ✓', name) }
  else { fail++; console.log('  ✗', name, detail ? '— ' + detail : '') }
}

// --- 用工程内 esbuild 正规转译 TS（手剥类型太脆） ---
const require_ = createRequire(import.meta.url)
const esbuild = require_(join(root, 'node_modules', 'esbuild', 'lib', 'main.js'))
const themeTs = readFileSync(join(root, 'src/renderer/src/theme.ts'), 'utf8')
const js = esbuild.transformSync(themeTs, { loader: 'ts', format: 'cjs' }).code
const fakeWindow = { matchMedia: () => ({ matches: false, addEventListener() {} }), innerWidth: 1280, innerHeight: 820 }
const mod = { exports: {} }
new Function('module', 'exports', 'window', 'document', js)(mod, mod.exports, fakeWindow, undefined)
const { THEMES, GRADIENTS, DEFAULT_APPEARANCE } = mod.exports

console.log('[test-theme] 主题引擎单测')

// 1) 8 套主题，键齐全
const expectIds = ['bluewhite', 'sakura', 'mint', 'violet', 'sunset', 'teal', 'midnight', 'aurum']
check('主题数量 = 8', Object.keys(THEMES || {}).length === 8, JSON.stringify(Object.keys(THEMES || {})))
check('主题键齐全', expectIds.every((id) => THEMES?.[id]), JSON.stringify(Object.keys(THEMES || {})))

// 2) 每套主题 token 完整 + 值合法（颜色/渐变）
const colorRe = /^(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\)|linear-gradient\([^)]*\)|(\d+(\.\d+)?[a-z%\s]+)*rgba?\([^)]*\))$/
const missing = []
const bad = []
for (const [id, t] of Object.entries(THEMES || {})) {
  for (const k of ['primary', 'primary-deep', 'primary-light', 'accent', 'ink', 'text-sub', 'text-muted', 'text-faint', 'text-faintest',
    'bg', 'card', 'surface-glass', 'topbar', 'line', 'line-soft', 'row-hover', 'chip', 'sel-row', 'sel-row-hover',
    'shadow', 'shadow-lg', 'grad', 'on-primary', 'scroll-thumb', 'fav', 'fav-idle', 'star', 'dim-base', 'eq-track']) {
    const v = t?.vars?.[k]
    if (v === undefined) missing.push(`${id}.${k}`)
    else if (!colorRe.test(String(v).trim())) bad.push(`${id}.${k}=${v}`)
  }
}
check('29 个语义 token 每套齐全', missing.length === 0, missing.join(','))
check('token 值均为合法颜色/渐变', bad.length === 0, bad.join(','))

// 3) 蓝白主题与旧蓝白色板一致性（防默认观感漂移）
const bw = THEMES?.bluewhite?.vars || {}
check('蓝白 primary 原值', bw['primary'] === '#1e6fff')
check('蓝白 bg 原值', bw['bg'] === '#f2f7ff')
check('蓝白 grad 原值', bw['grad'] === 'linear-gradient(135deg,#1e6fff 0%,#7fc4ff 100%)')

// 4) GRADIENTS：g1~g6 与旧版逐字节一致 + 主题签名键齐全
const legacyG = {
  g1: 'linear-gradient(135deg,#1E6FFF 0%,#7FC4FF 100%)',
  g2: 'linear-gradient(135deg,#0F3D91 0%,#1E6FFF 100%)',
  g3: 'linear-gradient(135deg,#1E6FFF 0%,#00B4FF 100%)',
  g4: 'linear-gradient(135deg,#7FC4FF 0%,#F2F7FF 100%)',
  g5: 'linear-gradient(135deg,#00B4FF 0%,#7FC4FF 100%)',
  g6: 'linear-gradient(135deg,#10214A 0%,#0F3D91 100%)'
}
check('g1~g6 旧值逐字节一致（老设置兼容）', Object.entries(legacyG).every(([k, v]) => GRADIENTS?.[k] === v),
  JSON.stringify(Object.fromEntries(Object.entries(legacyG).filter(([k, v]) => GRADIENTS?.[k] !== v))))
check('每主题签名渐变都在 GRADIENTS 表', expectIds.every((id) => GRADIENTS?.[THEMES[id]?.signature]))

// 5) settings 默认值 appearance + 死字段 theme 已删
const settingsSrc = readFileSync(join(root, 'src/main/core/settings.mjs'), 'utf8')
check('DEFAULT_SETTINGS 含 appearance', /appearance:\s*\{/.test(settingsSrc))
check('appearance 默认 themeId=bluewhite/glass=true/motion=full/acrylic=false',
  /themeId:\s*'bluewhite'/.test(settingsSrc) && /glass:\s*true/.test(settingsSrc) && /motion:\s*'full'/.test(settingsSrc) && /acrylic:\s*false/.test(settingsSrc))
check('死字段 theme 已移除', !/\n\s*theme:\s*\{/.test(settingsSrc))

// 6) style.css 变量化抽查：旧硬编码清零（允许 :root 默认值块本身）
const css = readFileSync(join(root, 'src/renderer/src/style.css'), 'utf8')
const cssBody = css.replace(/:root\s*\{[\s\S]*?\n\}/, '')
const stray = ['#8aa3cd', '#6c86b8', '#9db4d8', '#5f7ab0', '#e3eeff', '#eaf3ff', '#c4d9f7', '#ff5f8f', '#f5b301', '#c3d6f2', '#e7f0fc', '#dcebff', '#d0e4ff', '#eef5ff', 'rgba(255, 255, 255, 0.85)', 'rgba(10,20,45,1)']
  .filter((c) => cssBody.includes(c))
check('style.css 硬编码色收编完成', stray.length === 0, stray.join(','))
check('玻璃层选择器存在', css.includes("html[data-glass='on'] .playerbar"))
check('动效开关选择器存在', css.includes("html[data-motion='off']"))
check('live 背景预设存在', css.includes(".bg-live[data-live='aurora']") && css.includes("[data-live='glow']") && css.includes("[data-live='abyss']"))
check('View Transition 辅助存在', css.includes('::view-transition-new(root)'))
check('均衡器/呼吸 keyframes 存在', css.includes('@keyframes eq-bars') && css.includes('@keyframes breathe'))

// 7) Mini/歌词窗已接主题
const miniSrc = readFileSync(join(root, 'src/renderer/src/MiniWindow.vue'), 'utf8')
const lyricSrc = readFileSync(join(root, 'src/renderer/src/LyricWindow.vue'), 'utf8')
check('MiniWindow 已 import 主题引擎', miniSrc.includes("from './theme'"))
check('MiniWindow 本地 GRADIENTS 已删（防漂移）', !/const GRADIENTS: Record/.test(miniSrc))
check('歌词窗已挂 appearance 事件', lyricSrc.includes('onAppearanceChanged'))

// 8) bg:pick-image 支持 gif
const mainSrc = readFileSync(join(root, 'src/main/index.ts'), 'utf8')
check('背景选择器收 gif', /extensions:\s*\[[^\]]*'gif'/.test(mainSrc))
check('appearance:sync 通道存在', mainSrc.includes("ipcMain.on('appearance:sync'"))
check('主窗亚克力实验开关', mainSrc.includes("backgroundMaterial: wantAcrylic ? 'acrylic' : 'auto'"))

// 9) 默认外观对象
check('DEFAULT_APPEARANCE 默认值', DEFAULT_APPEARANCE && DEFAULT_APPEARANCE.themeId === 'bluewhite' && DEFAULT_APPEARANCE.glass === true && DEFAULT_APPEARANCE.motion === 'full' && DEFAULT_APPEARANCE.acrylic === false)

try { rmWork() } catch {}
function rmWork() { /* 无临时产物 */ }
console.log(`\n[test-theme] PASS ${pass} / FAIL ${fail}`)
process.exit(fail ? 1 : 0)
