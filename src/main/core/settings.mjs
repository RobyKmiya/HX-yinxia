// 音匣 · 设置层（M0）——JSON 文件存取，不含 electron
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'

export const DEFAULT_SETTINGS = {
  version: 1,
  folders: [],            // 监视/曲库根目录列表
  watch: true,            // 实时监视开关
  scanOnStart: false,
  player: {
    mode: 'list',         // order | list | one | random | smart
    gapless: true,
    crossfadeSec: 0,
    replayGain: false
  },
  output: {
    // M6 顺序4：引擎C WASAPI 独占输出
    engine: 'auto',       // auto（A/B 兜底）| C（优先独占，失败回退）
    device: 'default',    // 'default' 或设备 ID
    dop: true,            // DSD 走 DoP（独占下 DAC 原生 DSD）
    softVolume: true      // 独占下软件音量（false=bit-perfect 直通，音量交给 DAC）
  },
  lyric: {
    // D3：自动识别导入与配置
    autoPair: true,                 // 扫描时自动配对同名歌词
    pairPatterns: ['{name}.lrc', '{name}.krc', '{name}.qrc', '{name}.yrc', '{name}_翻译.lrc'],
    searchSubdirs: true,            // 在歌曲所在目录的子文件夹找歌词
    preferEmbedded: false,          // 内嵌歌词与本地文件冲突时的优先级
    offsetStepMs: 100
  },
  lyricStyle: {
    // 桌面歌词个性化（§6.7）
    fontFamily: '微软雅黑', fontSize: 34, bold: true,
    colorIdle: '#BFD9FF', color1: '#1E6FFF', color2: '#00B4FF',
    outlineWidth: 3, outlineColor: '#FFFFFF',
    shadowDepth: 4, bgMode: 'bar', bgOpacity: 25,
    lines: 2, bilingual: true, posY: 88   // posY = 距顶部百分比
  },
  lyricWin: { locked: true, width: 900, height: 150 },
  miniWin: { x: null, y: null, folded: false },
  background: {
    mode: 'gradient',            // gradient | image | live（流动渐变）
    gradientId: 'g1',
    imagePath: '',
    liveId: 'aurora',            // live 模式的预设
    blur: 0, dim: 0, opacity: 100
  },
  appearance: {
    // 0.4.0 观感升级：主题/材质/动效（与 background 壁纸层解耦）
    themeId: 'bluewhite',        // THEMES 键（见 renderer theme.ts）
    glass: true,                 // 应用内半透明玻璃层
    motion: 'full',              // full | reduced | off
    acrylic: false               // 主窗 Win11 亚克力（实验，重启生效）
  }
}

/** 读设置；文件不存在或损坏时返回默认值（不自动写盘）。 */
export function loadSettings(dataDir) {
  const p = join(dataDir, 'settings.json')
  try {
    if (existsSync(p)) {
      const parsed = JSON.parse(readFileSync(p, 'utf8'))
      return deepMerge(structuredClone(DEFAULT_SETTINGS), parsed)
    }
  } catch {
    // 损坏设置回退默认，原文件保留待人工处理
  }
  return structuredClone(DEFAULT_SETTINGS)
}

/** 保存设置（整份写入，写入前确保目录存在）。 */
export function saveSettings(dataDir, settings) {
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(join(dataDir, 'settings.json'), JSON.stringify(settings, null, 2), 'utf8')
  return settings
}

function deepMerge(base, patch) {
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
      deepMerge(base[k], v)
    } else {
      base[k] = v
    }
  }
  return base
}
