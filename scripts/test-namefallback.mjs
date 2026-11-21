// 文件名兜底命名方向回归（0.4.4）：同目录投票 / 双向拆分 / 音质括注剥离 / 数字曲号优先
// 用法: node scripts/test-namefallback.mjs
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const require_ = createRequire(import.meta.url)
const esbuild = require_(join(root, 'node_modules', 'esbuild', 'lib', 'main.js'))
const src = readFileSync(join(root, 'src/main/core/scanner.mjs'), 'utf8')
// scanner.mjs 是 ESM + 依赖 music-metadata/fs —— 只抽三个纯函数段转译执行
const grab = (name) => {
  const start = src.indexOf(`export function ${name}`)
  if (start < 0) throw new Error(`找不到 ${name}`)
  let depth = 0, i = src.indexOf('{', start)
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++
    else if (src[j] === '}') { depth--; if (depth === 0) { i = j + 1; break } }
  }
  return src.slice(start, i).replace('export ', '')
}
const QUALITY = src.match(/const QUALITY_TAG_RE = .*\n/)[0]
const code = `${QUALITY}\n${grab('guessArtistTitleConvention')}\n${grab('splitArtistTitle')}\nreturn { guessArtistTitleConvention, splitArtistTitle }`
const { guessArtistTitleConvention, splitArtistTitle } = new Function(code)()

let pass = 0, fail = 0
const ok = (c, m, d = '') => { console.log(c ? '  ✓' : '  ✗', m, !c ? '— ' + d : ''); c ? pass++ : fail++ }

console.log('[test-namefallback] 命名方向回归')

// 1) 经典摇滚真目录的 10 个文件名 → 投票应为 title-first
const real = [
  "Don't Cry  - Guns N' Roses 枪炮玫瑰【Hi-Res】",
  'Eagles《Hotel California》百万豪装录音棚大声听',
  "Lemon Tree - Fool's Garden 愚人花园乐队【Hi-Res】",
  "November Rain - Guns N' Roses【Hi-Res】",
  'Stairway to Heaven - Led Zeppelin 齐柏林飞艇【Hi-Res】',
  '「重返黑暗」Back In Black - AC_DC',
  '【4K Hi-Res 黑胶试听】 加州旅馆现场版《Hotel California》Eagles 老鹰乐队黑胶试听',
  '草东《在》【Hi-Res 24bit_192kHz】',
  '草东《老张》【Hi-Res 24bit_192kHz】',
  '【Hi-Res】張雨生 永公街的街长 无损音质'
]
ok(guessArtistTitleConvention(real) === 'title-first', '经典摇滚目录投票 = title-first')

// 2) 反向目录（业界惯例 艺人 - 曲名）应保持 artist-first（零回归）
const standard = ['周杰伦 - 晴天', '周杰伦 - 七里香', '林俊杰 - 江南']
ok(guessArtistTitleConvention(standard) === 'artist-first', '惯例目录保持 artist-first')

// 3) 无信号 → 默认 artist-first
ok(guessArtistTitleConvention(['Foo - Bar', 'Baz - Qux']) === 'artist-first', '无信号默认 artist-first')

// 4) splitArtistTitle 双向
const a = splitArtistTitle('「重返黑暗」Back In Black - AC_DC', 'title-first')
ok(a.title === '「重返黑暗」Back In Black' && a.artist === 'AC_DC',
  'title-first: 曲名=重返黑暗BackInBlack 艺人=AC_DC', JSON.stringify(a))
const b = splitArtistTitle('周杰伦 - 晴天', 'artist-first')
ok(b.artist === '周杰伦' && b.title === '晴天', 'artist-first: 周杰伦/晴天', JSON.stringify(b))

// 5) 音质括注剥离
const c = splitArtistTitle("Don't Cry  - Guns N' Roses 枪炮玫瑰【Hi-Res】", 'title-first')
ok(c.title === "Don't Cry" && c.artist === "Guns N' Roses 枪炮玫瑰",
  '音质括注剥离（曲名/艺人双剥）', JSON.stringify(c))
const d = splitArtistTitle('【4K Hi-Res 黑胶试听】 加州旅馆现场版', 'artist-first')
ok(d === null || d.title.includes('加州旅馆'), '纯前缀噪声不算拆分信号')

// 6) 数字曲号优先于方向判定
ok(splitArtistTitle('01 - 晴天', 'title-first') === null, '数字曲号头返回 null（trackNo 路径处理）')

// 7) 草东无 ' - ' → null（整名兜底）
ok(splitArtistTitle('草东《在》【Hi-Res 24bit_192kHz】', 'title-first') === null, '无分隔符返回 null')

console.log(`\n[test-namefallback] PASS ${pass} / FAIL ${fail}`)
process.exit(fail ? 1 : 0)
