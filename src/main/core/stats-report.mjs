// 音匣 · 统计报告聚合（M6 顺序3）：总览/Top10/月度柱状/评分分布
// 全部只读查询，数据来自 tracks + play_history

export function aggregateReport(db) {
  const total = db.prepare(`
    SELECT COUNT(*) AS tracks,
           COALESCE(SUM(favorite),0) AS favorites,
           SUM(CASE WHEN rating>0 THEN 1 ELSE 0 END) AS rated,
           COALESCE(SUM(play_count),0) AS playTotal,
           COALESCE(SUM(duration_s),0) AS librarySeconds
    FROM tracks WHERE missing=0`).get()

  const hist = db.prepare(`
    SELECT COALESCE(SUM(played_ms),0) AS playedMs, COUNT(*) AS sessions,
           SUM(CASE WHEN completed=1 THEN 1 ELSE 0 END) AS completed
    FROM play_history`).get()

  const topTracks = db.prepare(`
    SELECT id, title, artist, play_count AS playCount, rating, favorite
    FROM tracks WHERE missing=0 AND play_count>0
    ORDER BY play_count DESC, last_played_at DESC LIMIT 10`).all()

  const topArtists = db.prepare(`
    SELECT COALESCE(NULLIF(artist,''),'未知') AS artist,
           COUNT(*) AS tracks, SUM(play_count) AS plays
    FROM tracks WHERE missing=0 GROUP BY COALESCE(NULLIF(artist,''),'未知')
    ORDER BY plays DESC, tracks DESC LIMIT 10`).all()

  const topAlbums = db.prepare(`
    SELECT COALESCE(NULLIF(album,''),'未知') AS album,
           COUNT(*) AS tracks, SUM(play_count) AS plays
    FROM tracks WHERE missing=0 GROUP BY COALESCE(NULLIF(album,''),'未知')
    ORDER BY plays DESC LIMIT 10`).all()

  // 近 12 个月月度播放次数
  const monthly = db.prepare(`
    SELECT strftime('%Y-%m', played_at) AS ym, COUNT(*) AS plays,
           COALESCE(SUM(played_ms),0) AS playedMs
    FROM play_history
    WHERE played_at >= datetime('now', '-11 months', 'start of month')
    GROUP BY ym ORDER BY ym`).all()

  // 评分分布（0=未评分 不计）
  const ratingDist = db.prepare(`
    SELECT rating/2 AS stars, COUNT(*) AS n
    FROM tracks WHERE missing=0 AND rating>0
    GROUP BY rating/2 ORDER BY stars`).all()

  // 最近 7 天
  const recent = db.prepare(`
    SELECT COUNT(*) AS plays, COALESCE(SUM(played_ms),0) AS playedMs
    FROM play_history WHERE played_at >= datetime('now','-7 days')`).get()

  // 格式分布
  const formats = db.prepare(`
    SELECT UPPER(format) AS format, COUNT(*) AS n
    FROM tracks WHERE missing=0 GROUP BY UPPER(format) ORDER BY n DESC`).all()

  return {
    overview: {
      tracks: total.tracks,
      favorites: total.favorites,
      rated: total.rated,
      playTotal: total.playTotal,
      libraryHours: Math.round((total.librarySeconds / 3600) * 10) / 10,
      playedHours: Math.round((hist.playedMs / 3600000) * 10) / 10,
      sessions: hist.sessions,
      completedRate: hist.sessions ? Math.round((hist.completed / hist.sessions) * 100) : 0,
      weekPlays: recent.plays,
      weekHours: Math.round((recent.playedMs / 3600000) * 100) / 100
    },
    topTracks, topArtists, topAlbums,
    monthly: fillMonths(monthly),
    ratingDist,
    formats
  }
}

/** 补齐近 12 个月空月份（前端柱状图连续） */
function fillMonths(rows) {
  const map = new Map(rows.map((r) => [r.ym, r]))
  const out = []
  const now = new Date()
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    const ym = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0')
    const hit = map.get(ym)
    out.push({ ym, plays: hit ? hit.plays : 0, playedMs: hit ? hit.playedMs : 0 })
  }
  return out
}
