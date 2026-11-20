// 音匣 · 冒烟测试主体：在 Electron 的 Node（ELECTRON_RUN_AS_NODE）下运行
// 覆盖：建库 → 样本生成 → 扫描入库 → 查询/排序/搜索 → 用户数据隔离 → 失联标记
import { rmSync, existsSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { openDb } from '../src/main/core/db.mjs'
import { scanFolders } from '../src/main/core/scanner.mjs'
import { queryTracks, affinityScore } from '../src/main/core/query.mjs'
import { loadSettings, saveSettings, DEFAULT_SETTINGS } from '../src/main/core/settings.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
// 每次冒烟用独立运行目录：运行中的应用（暂停的引擎B泵）可能锁住旧样本文件
const smokeRoot = join(root, '.smoke')
const work = join(smokeRoot, 'run-' + Date.now())
const samples = join(work, 'samples')
const covers = join(work, 'covers')
const dbDir = join(work, 'db')

let failures = 0
const ok = (cond, label) => {
  if (cond) console.log('PASS:', label)
  else {
    failures++
    console.error('FAIL:', label)
  }
}

// 0) 清理历史 run 目录（尽力而为，被锁则跳过）
try {
  for (const d of readdirSync(smokeRoot)) {
    if (d.startsWith('run-')) {
      rmSync(join(smokeRoot, d), { recursive: true, force: true, maxRetries: 2, retryDelay: 200 })
    }
  }
} catch {}

// 1) 生成样本（复用 gen-samples.mjs）
const gen = spawnSync(process.execPath, [join(root, 'scripts', 'gen-samples.mjs'), samples], { stdio: 'inherit' })
ok(gen.status === 0, '样本生成成功')

// 2) 建库
const db = openDb(dbDir)
for (const t of ['tracks', 'folders', 'lyrics', 'playlists', 'playlist_items', 'play_history', 'views', 'jobs']) {
  ok(!!db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).get(t), `表 ${t} 存在`)
}

// 3) 设置读写往返
saveSettings(dbDir, { ...loadSettings(dbDir), folders: [samples] })
const s2 = loadSettings(dbDir)
ok(s2.folders.length === 1 && s2.lyric.autoPair === DEFAULT_SETTINGS.lyric.autoPair, '设置保存/读取往返（含默认值合并）')

// 4) 扫描入库
let progressSeen = 0
const report = await scanFolders(db, [samples], covers, () => progressSeen++)
ok(progressSeen > 0, `扫描进度回调 ${progressSeen} 次`)
ok(report.failed === 0, `扫描零失败（${JSON.stringify({ scanned: report.scanned, added: report.added })}）`)
ok(report.errors.length === 0, '无错误条目')
ok(report.added === report.scanned, '首次扫描全部为新增')
ok(report.scanned >= 5, `扫描到 ${report.scanned} 个音频（含 WAV；有 ffmpeg 则 ≥7）`)

// 5) 查询/排序/搜索
const all = queryTracks(db, {})
ok(all.total === report.scanned, `查询总数 ${all.total} = 入库数`)
const byHiFi = queryTracks(db, { sort: 'hifi_desc' })
ok(byHiFi.rows[0].title.includes('蓝白') || byHiFi.rows[0].title.includes('云端'), 'Hi-Res 排序可执行')
const searched = queryTracks(db, { search: '蓝白' })
ok(searched.total >= 1, "搜索 '蓝白' 命中 ≥1")

// 标签解析验证：flac/mp3 若存在，artist 应来自 ID3/Vorbis 标签而非文件名
const tagged = queryTracks(db, { search: '音匣试音团' })
if (existsSync(join(samples, '音匣试音团 - 蓝白序曲.flac')) || existsSync(join(samples, '音匣试音团 - 海风圆舞曲.mp3'))) {
  ok(tagged.total >= 1, 'ID3/Vorbis 标签 artist 解析正确')
} else {
  console.log('SKIP: 无 ffmpeg 样本，跳过标签断言')
}

// 文件名兜底验证："02 - 云端慢板.wav" → 曲号02 + 标题，艺人不猜
const fallback = queryTracks(db, { search: '云端慢板' })
ok(
  fallback.total === 1 && fallback.rows[0].artist == null,
  '文件名兜底：纯数字前缀识别为曲号，艺人留空'
)

// 6) 用户数据（评分/收藏/播放统计）不被重扫覆盖
db.prepare(`UPDATE tracks SET rating=8, favorite=1, play_count=10, last_played_at=datetime('now','-5 days') WHERE title LIKE '%蓝白%'`).run()
const affBefore = affinityScore(queryTracks(db, { search: '蓝白序曲' }).rows[0])
ok(affBefore > 0.5, `好感度综合分计算 >0.5（${affBefore.toFixed(2)}）`)
await scanFolders(db, [samples], covers, () => {})
const again = queryTracks(db, { search: '蓝白序曲' }).rows[0]
ok(again.rating === 8 && again.favorite === 1 && again.playCount === 10, '重扫后评分/收藏/播放统计保留')

// 7) 文件失联标记
const delTarget = queryTracks(db, { search: '暮色回声' }).rows[0]
const { unlinkSync } = await import('node:fs')
unlinkSync(delTarget.path)
const report2 = await scanFolders(db, [samples], covers, () => {})
ok(report2.missing === 1, '删除文件后重扫 → missing=1')
const miss = queryTracks(db, {}).rows.find((r) => r.missing === 1)
ok(!!miss && miss.title.includes('暮色回声'), '失联曲目进回收站视图（未物理删除）')

// 8) M2：歌单 / 视图 / 批量 / M3U8
const { listPlaylists, createPlaylist, playlistTracks, addToPlaylist, removeFromPlaylist, moveInPlaylist, setSmartRules } = await import('../src/main/core/playlists.mjs')
const { listViews, saveView, deleteView } = await import('../src/main/core/views.mjs')
const { batchFavorite, batchRating, removeTracks } = await import('../src/main/core/batch.mjs')
const { exportM3U, importM3U } = await import('../src/main/core/m3u.mjs')

const plName = 'M2测试歌单'
createPlaylist(db, plName)
const pl = listPlaylists(db).find((p) => p.name === plName)
const ids = queryTracks(db, { sort: 'title_asc', limit: 4 }).rows.map((r) => r.id)
addToPlaylist(db, pl.id, ids)
addToPlaylist(db, pl.id, ids) // 重复添加应被 OR IGNORE
ok(playlistTracks(db, pl.id).length === 4, '歌单添加去重（4 首）')
moveInPlaylist(db, pl.id, ids[0], 1)
ok(playlistTracks(db, pl.id)[0].id === ids[1], '歌单曲目上移/下移换位')
removeFromPlaylist(db, pl.id, [ids[3]])
ok(playlistTracks(db, pl.id).length === 3, '歌单移除单曲')

const pl2Name = 'M2智能歌单'
createPlaylist(db, pl2Name, 'smart', { match: 'all', conditions: [{ field: 'rating', op: 'gte', value: 6 }, { field: 'favorite', op: 'eq', value: true }] })
const smartPl = listPlaylists(db).find((p) => p.name === pl2Name)
const smartRows = playlistTracks(db, smartPl.id)
ok(smartRows.every((r) => r.rating >= 6 && r.favorite === 1) && smartRows.length >= 1, `智能歌单规则求值（命中 ${smartRows.length}）`)

saveView(db, { name: '高分无损', sort: 'hifi_desc', filter: { minRating: 4 } })
const vs = listViews(db).find((v) => v.name === '高分无损')
ok(!!vs && vs.filter.minRating === 4, '自定义视图保存')
deleteView(db, '高分无损')
ok(!listViews(db).some((v) => v.name === '高分无损'), '自定义视图删除')

batchFavorite(db, ids.slice(0, 2), false)
const favRow = queryTracks(db, {}).rows.find((r) => r.id === ids[0])
ok(favRow.favorite === 0, '批量取消收藏')
batchRating(db, ids.slice(0, 2), 7)
ok(queryTracks(db, {}).rows.find((r) => r.id === ids[0]).rating === 7, '批量打分 3.5 星(7)')

const m3uPath = join(work, 'export.m3u8')
exportM3U(db, pl.id, m3uPath)
const impPl = listPlaylists(db).find((p) => p.name === plName)
const imp = importM3U(db, impPl.id, m3uPath)
ok(imp.matched === 3, `M3U8 导出→导入回环（匹配 ${imp.matched}/3）`)

const rm = removeTracks(db, [ids[2]], { deleteFiles: false })
ok(rm.removed === 1 && !queryTracks(db, {}).rows.some((r) => r.id === ids[2]), '移出曲库（仅删记录）')

db.close()
console.log(failures === 0 ? '\nSMOKE PASS（全部通过）' : `\nSMOKE FAIL：${failures} 项失败`)
process.exit(failures === 0 ? 0 : 1)
