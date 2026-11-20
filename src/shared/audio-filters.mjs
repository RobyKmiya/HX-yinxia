// 音匣 · 导出音频滤镜链（剪辑台与编辑轨共用）
//
// 顺序很重要：先整体增益（volume），再淡入淡出（afade）。
// 反过来先淡化再放大，淡入起点会被抬起来，听起来像「突然出声」。
export const GAIN_MIN = -24
export const GAIN_MAX = 24

/** 铃声模板的硬上限（秒）：超过就截断，主进程也会兜一层 */
export const RINGTONE_MAX_SEC = 40

/** 铃声模板的默认参数（配合 ≤40s 自动淡出） */
export const RINGTONE_PRESET = {
  format: 'mp3',
  bitrate: 320,
  fadeIn: 0.4,
  fadeOut: 2.5,
  tag: '铃声'
}

/** 夹取增益范围，避免手抖输入把耳朵炸了 */
export function clampGain(db) {
  const g = Number(db)
  if (!Number.isFinite(g)) return 0
  return Math.min(GAIN_MAX, Math.max(GAIN_MIN, g))
}

/**
 * 构造 -af 用的滤镜串（不含 -af 本身）。
 * @param {{gainDb?:number, fadeIn?:number, fadeOut?:number, total?:number}} o
 * @returns {string} 例如 'volume=6.00dB,afade=t=in:st=0:d=0.500,afade=t=out:st=9.000:d=2.000'
 */
export function buildAudioFilters({ gainDb = 0, fadeIn = 0, fadeOut = 0, total = 0 } = {}) {
  const parts = []
  const g = clampGain(gainDb)
  if (Math.abs(g) > 0.01) parts.push(`volume=${g.toFixed(2)}dB`)

  const dur = Math.max(0, Number(total) || 0)
  // 淡化各不超过总时长的一半，否则两段会互相覆盖
  const fi = Math.min(Math.max(0, Number(fadeIn) || 0), dur / 2)
  const fo = Math.min(Math.max(0, Number(fadeOut) || 0), dur / 2)
  if (fi > 0) parts.push(`afade=t=in:st=0:d=${fi.toFixed(3)}`)
  if (fo > 0) parts.push(`afade=t=out:st=${(dur - fo).toFixed(3)}:d=${fo.toFixed(3)}`)
  return parts.join(',')
}

/** 增益 dB 转线性倍数（试听时用 GainNode 复现同样的响度） */
export function gainToLinear(db) {
  return Math.pow(10, clampGain(db) / 20)
}

/** 铃声区间截断：[start, min(end, start+40)]。核心与 UI 都用它，别各截一遍 */
export function clampRingtoneRange(start, end) {
  const s = Math.max(0, Number(start) || 0)
  const e = Math.max(s, Number(end) || 0)
  return [s, Math.min(e, s + RINGTONE_MAX_SEC)]
}
