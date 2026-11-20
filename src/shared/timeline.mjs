// 音匣 · 编辑轨纯函数（主进程与渲染层共用，保证「删除/追加/总时长」两边算法一致）
// 片段结构：{ path, title?, start, end }，start/end 是**源文件时间**（秒）

/** 片段总时长（秒） */
export function totalDuration(segments) {
  return (segments || []).reduce((s, x) => s + Math.max(0, (x.end || 0) - (x.start || 0)), 0)
}

/**
 * 从编辑轨里挖掉 [a,b]（只对同源 path 的片段生效，别的曲目的片段原样保留）。
 * 被切穿的片段会裂成前后两段；剩余碎片 < 0.01s 直接丢弃。
 */
export function deleteRange(segments, path, a, b) {
  const start = Math.max(0, Math.min(a, b))
  const end = Math.max(a, b)
  const out = []
  for (const s of segments || []) {
    if (s.path !== path) {
      out.push({ ...s })
      continue
    }
    if (s.end <= start || s.start >= end) {
      out.push({ ...s })
      continue
    }
    if (s.start < start) out.push({ ...s, end: Math.min(start, s.end) })
    if (s.end > end) out.push({ ...s, start: Math.max(end, s.start) })
  }
  return out.filter((x) => (x.end || 0) - (x.start || 0) > 0.01)
}

/** 在编辑轨末尾追加一段（多段拼接/串烧） */
export function appendSegment(segments, seg) {
  if (!seg || !seg.path) return [...(segments || [])]
  const a = Math.max(0, Number(seg.start) || 0)
  const b = Math.max(a, Number(seg.end) || 0)
  if (b - a < 0.01) return [...(segments || [])]
  return [...(segments || []), { path: seg.path, title: seg.title || '', start: a, end: b }]
}

/** 从编辑轨里移除第 i 段 */
export function removeSegment(segments, index) {
  const list = [...(segments || [])]
  if (index < 0 || index >= list.length) return list
  list.splice(index, 1)
  return list
}

/** 把编辑轨裁到前 limit 秒（试听用；返回新数组，不改原对象） */
export function clampTimeline(segments, limit) {
  const out = []
  let left = Math.max(0, limit)
  for (const s of segments || []) {
    if (left <= 0.01) break
    const d = Math.max(0, (s.end || 0) - (s.start || 0))
    const take = Math.min(d, left)
    if (take > 0.01) out.push({ ...s, end: s.start + take })
    left -= take
  }
  return out
}
