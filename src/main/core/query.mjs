// 音匣 · 曲库查询（M0）——排序白名单 + 搜索 + 分页

const SORT_MAP = {
  added_desc: 'added_at DESC, id DESC',
  added_asc: 'added_at ASC, id ASC',
  title_asc: 'title COLLATE NOCASE ASC, id ASC',
  title_desc: 'title COLLATE NOCASE DESC, id DESC',
  artist_asc: 'artist COLLATE NOCASE ASC, album COLLATE NOCASE ASC, id ASC',
  album_asc: 'album COLLATE NOCASE ASC, disc ASC, track_no ASC, id ASC',
  duration_desc: 'duration_s DESC, id ASC',
  play_count_desc: 'play_count DESC, id ASC',
  rating_desc: 'rating DESC, play_count DESC, id ASC',
  rating_asc: 'rating ASC, id ASC',
  format_asc: 'format COLLATE NOCASE ASC, sample_rate DESC, id ASC',
  hifi_desc: 'sample_rate DESC, bit_depth DESC, id ASC', // §6.4 HiFi 分组
  favorite_first: 'favorite DESC, rating DESC, id ASC'
}

export const SORT_KEYS = Object.keys(SORT_MAP)

/**
 * 曲库查询。
 * @param q {{search?:string, sort?:string, limit?:number, offset?:number, favoriteOnly?:boolean, minRating?:number}}
 * @returns {{rows:object[], total:number}}
 */
export function queryTracks(db, q = {}) {
  const sort = SORT_MAP[q.sort] || SORT_MAP.added_desc
  const limit = Math.min(Math.max(q.limit ?? 200, 1), 2000)
  const offset = Math.max(q.offset ?? 0, 0)

  const where = []
  const args = {}
  if (q.search) {
    where.push('(title LIKE @s OR artist LIKE @s OR album LIKE @s)')
    args.s = `%${q.search}%`
  }
  if (q.favoriteOnly) where.push('favorite=1')
  if (q.folder) {
    // 文件夹视图：按前缀匹配（统一分隔符，大小写不敏感）
    where.push("lower(substr(replace(path,'/','\\'),1,length(@folder)))=lower(@folder)")
    args.folder = String(q.folder).replace(/[\\/]+$/, '')
  }
  if (typeof q.minRating === 'number' && q.minRating > 0) {
    where.push('rating>=@minRating')
    args.minRating = q.minRating
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''

  const total = db.prepare(`SELECT COUNT(*) AS n FROM tracks ${whereSql}`).get(args).n
  const rows = db.prepare(
    `SELECT id, path, title, artist, album, format, duration_s AS duration,
            rating, favorite, play_count AS playCount, last_played_at AS lastPlayedAt,
            sample_rate AS sampleRate, bit_depth AS bitDepth, channels, replay_gain AS replayGain,
            cover_path AS cover, cover_source AS coverSource, cover_manual AS coverManual,
            added_at AS addedAt, missing
     FROM tracks ${whereSql}
     ORDER BY ${sort} LIMIT ${limit} OFFSET ${offset}`
  ).all(args)
  return { rows, total }
}

/** 好感度综合分（§6.3，M2 开始用于"最懂我"排序，M0 预置计算函数供测试） */
export function affinityScore(track, weights, nowMs = Date.now()) {
  const w = { rating: 0.4, favorite: 0.2, plays: 0.2, recency: 0.2, ...(weights || {}) }
  const ratingPart = ((track.rating || 0) / 10) * w.rating
  const favPart = (track.favorite ? 1 : 0) * w.favorite
  const playPart = Math.min(track.playCount || 0, 50) / 50 * w.plays
  let recencyPart = 0
  if (track.lastPlayedAt) {
    const days = (nowMs - Date.parse(track.lastPlayedAt)) / 86400000
    recencyPart = Math.max(0, 1 - days / 30) * w.recency
  }
  return ratingPart + favPart + playPart + recencyPart
}
