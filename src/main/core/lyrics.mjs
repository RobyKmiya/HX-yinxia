// 音匣 · 歌词中心（M3）：解析 + 本地自动配对导入（D3 拍板：不做在线搜索）
// 支持：LRC（逐行+增强）、KRC（酷狗，XOR+zlib 解密）、明文 QRC/YRC（逐字）；翻译/罗马音行拆分
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { inflateSync } from 'node:zlib'
import { nowIso } from './db.mjs'

const LYRIC_EXT = new Set(['.lrc', '.krc', '.qrc', '.yrc'])

// 酷狗 KRC 解密 key（社区公开实现；本地样本待对拍）
const KRC_KEY = [64, 71, 103, 103, 100, 43, 42, 56, 43, 116, 101, 113, 62, 108, 112, 117, 77, 105, 55, 109, 101, 48, 48, 52, 52, 54, 118, 111, 116, 50, 108, 49, 55, 110, 110, 104, 55, 113, 102, 108, 110, 116, 57, 51, 53, 105, 48, 50, 52, 51, 48, 49, 53, 112, 57, 51, 54, 53, 51, 49, 51, 50, 53, 49]

/** KRC → 解密文本（XOR + zlib） */
export function decryptKrc(buf) {
  try {
    const head = buf.slice(4) // 跳过 4 字节 magic
    const out = Buffer.alloc(head.length)
    for (let i = 0; i < head.length; i++) out[i] = head[i] ^ KRC_KEY[i % KRC_KEY.length]
    return inflateSync(out).toString('utf8')
  } catch {
    return null
  }
}

/** 判断时间戳行类型 */
const WORD_LINE = /^\[(\d+),(\d+)\]/        // QRC/YRC/KRC: [startMs,durMs]
const TIME_LINE = /^\[(\d+):(\d+)(?:\.(\d+))?\]/  // LRC: [mm:ss.xx]

/** 宽容解析：LRC / 明文逐字 QRC / YRC / KRC(已解密文本) */
export function parseLyricText(text, hintExt = '') {
  if (!text || !text.trim()) return null
  const lines = []
  let offset = 0
  let sawWord = false
  let sawTime = false

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (/^\[offset:\s*([+-]?\d+)\]/i.test(line)) {
      offset = -Number(RegExp.$1)
      continue
    }
    if (/^\[(ti|ar|al|by|length|re|ve|kana|au|tool):/i.test(line)) continue
    if (/^<translation>/i.test(line) || /^<\/?(translation|ktext|krc)/i.test(line)) continue

    // 逐字行 [start,dur] ... <st,sd,...>字
    const wm = line.match(WORD_LINE)
    if (wm) {
      sawWord = true
      const t0 = Number(wm[1])
      const dur = Number(wm[2])
      const words = []
      const re = /<(\d+),(\d+)[^>]*>([^<]*)/g
      let m
      while ((m = re.exec(line))) words.push({ t: Number(m[1]), d: Number(m[2]), w: m[3] })
      const text0 = words.map((w) => w.w).join('') || line.replace(WORD_LINE, '')
      if (text0.trim()) lines.push({ t: t0, d: dur, text: text0, words })
      continue
    }

    // LRC 行 [mm:ss.xx]（支持一行多时间戳）
    const tm = line.match(/^((?:\[\d+:\d+(?:\.\d+)?\])+)(.*)$/)
    if (tm) {
      sawTime = true
      const stamps = tm[1].match(/\[\d+:\d+(?:\.\d+)?\]/g) || []
      const body = tm[2].trim()
      if (!body) continue
      for (const s of stamps) {
        const m2 = s.match(TIME_LINE)
        const t = Number(m2[1]) * 60000 + Number(m2[2]) * 1000 + (m2[3] ? Number('0.' + m2[3].padEnd(3, '0')) * 1000 : 0)
        lines.push({ t, text: body })
      }
    }
  }

  lines.sort((a, b) => a.t - b.t)
  if (!lines.length) return { kind: 'plain', lines: [], offset }
  if (sawWord && hintExt !== '.lrc') return { kind: 'word', lines, offset }
  return { kind: 'lrc', lines, offset }
}

/** 读取歌词文件 → 解析结果（KRC 自动解密） */
export function readLyricFile(path) {
  const ext = path.slice(path.lastIndexOf('.')).toLowerCase()
  try {
    if (ext === '.krc') {
      const text = decryptKrc(readFileSync(path))
      return text ? parseLyricText(text, ext) : null
    }
    return parseLyricText(readFileSync(path, 'utf8'), ext)
  } catch {
    return null
  }
}

/** 双语拆分：主行保留原文，翻译行（不含时间轴字标签的短行/或 *_翻译 文件）→ translation 数组 */
export function splitTranslation(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim())
  // 启发式：同一时间戳出现两次 → 第二次视为翻译
  const main = []
  const trans = []
  const seenStamp = new Map()
  for (const l of lines) {
    const tm = l.match(/^((?:\[\d+:\d+(?:\.\d+)?\])+)(.*)$/)
    if (tm && tm[2].trim()) {
      const key = tm[1]
      if (seenStamp.has(key)) trans.push(l)
      else {
        seenStamp.set(key, true)
        main.push(l)
      }
    } else main.push(l)
  }
  return { main: main.join('\n'), trans: trans.join('\n'), hasTrans: trans.length > 0 }
}

/** 自动配对：为给定音频路径找歌词文件（同名 + patterns + 子目录可选） */
export function findLyricFileFor(audioPath, settings) {
  const dir = dirname(audioPath)
  const stem = basename(audioPath).replace(/\.[^.]+$/, '')
  const candidates = []
  // 标准扩展名永远参与（旧 settings 里 pairPatterns 可能只有 .lrc）
  const std = ['{name}.lrc', '{name}.krc', '{name}.qrc', '{name}.yrc', '{name}_翻译.lrc']
  const configured = (settings?.lyric?.pairPatterns || []).filter((p) => !std.includes(p))
  const patterns = [...configured, ...std]
  for (const pat of patterns) candidates.push(join(dir, pat.replace('{name}', stem)))
  // 子目录（lrc/lyrics/歌词 等常见命名 + 任意子目录浅扫一层）
  if (settings?.lyric?.searchSubdirs) {
    try {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue
        for (const pat of patterns) {
          const p = join(dir, e.name, pat.replace('{name}', stem))
          if (existsSync(p)) candidates.push(p)
        }
      }
    } catch {}
  }
  // 主歌词（非翻译）优先
  const sorted = candidates.filter(existsSync).sort((a, b) => (a.includes('翻译') ? 1 : 0) - (b.includes('翻译') ? 1 : 0))
  return sorted[0] || null
}

/** 为曲库批量自动配对歌词并入库（返回 {paired, embedded, skipped}） */
export function autoPairLyrics(db, settings) {
  if (!settings?.lyric?.autoPair) return { paired: 0, embedded: 0, skipped: 0 }
  const rows = db.prepare('SELECT id, path, title FROM tracks WHERE missing=0').all()
  const hasLyric = db.prepare('SELECT id FROM lyrics WHERE track_id=? AND source IN (\'paired\',\'embedded\') LIMIT 1')
  const del = db.prepare('DELETE FROM lyrics WHERE track_id=? AND source=\'paired\'')
  const ins = db.prepare('INSERT OR REPLACE INTO lyrics(track_id, kind, offset_ms, source, content, translation, roma, created_at) VALUES(?,?,?,?,?,?,?,?)')
  let paired = 0
  let embedded = 0
  let skipped = 0
  const tx = db.transaction(() => {
    for (const t of rows) {
      const existing = hasLyric.get(t.id)
      const file = findLyricFileFor(t.path, settings)
      if (!file) {
        if (!existing) skipped++
        continue
      }
      const parsed = readLyricFile(file)
      if (!parsed || !parsed.lines.length) {
        if (!existing) skipped++
        continue
      }
      const stem = basename(file)
      const lower = file.toLowerCase()
      let content = lower.endsWith('.krc') ? (decryptKrc(readFileSync(file)) || '') : readFileSync(file, 'utf8')
      let translation = null
      if (lower.endsWith('.lrc')) {
        const sp = splitTranslation(content)
        content = sp.main
        translation = sp.hasTrans ? sp.trans : null
      }
      del.run(t.id)
      ins.run(t.id, parsed.kind, 0, 'paired', content, translation, null, nowIso())
      paired++
    }
  })
  tx()
  return { paired, embedded, skipped }
}
