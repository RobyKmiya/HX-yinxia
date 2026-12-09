// 音匣 · 数据层（M0）——不依赖 electron，便于 CLI 冒烟测试
import Database from 'better-sqlite3'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tracks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT NOT NULL UNIQUE,
  filesize INTEGER,
  title TEXT, artist TEXT, album TEXT, album_artist TEXT,
  genre TEXT, year INTEGER, track_no INTEGER, disc INTEGER,
  duration_s REAL, bitrate INTEGER, sample_rate INTEGER,
  bit_depth INTEGER, channels INTEGER,
  format TEXT, container TEXT,
  cover_path TEXT,
  rating INTEGER NOT NULL DEFAULT 0,          -- 0-10，半星制，0=未评分
  favorite INTEGER NOT NULL DEFAULT 0,        -- 0/1 红心
  play_count INTEGER NOT NULL DEFAULT 0,
  skip_count INTEGER NOT NULL DEFAULT 0,
  last_played_at TEXT,
  replay_gain REAL,
  added_at TEXT NOT NULL,
  modified_at TEXT,
  missing INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist);
CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album);
CREATE INDEX IF NOT EXISTS idx_tracks_added ON tracks(added_at DESC);
CREATE INDEX IF NOT EXISTS idx_tracks_play_count ON tracks(play_count DESC);
CREATE INDEX IF NOT EXISTS idx_tracks_rating ON tracks(rating DESC);

CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT NOT NULL UNIQUE,
  watch INTEGER NOT NULL DEFAULT 1,
  added_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lyrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'lrc',           -- lrc | word(逐字)
  offset_ms INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'paired',      -- paired | import | paste | embedded | manual
  content TEXT NOT NULL,
  translation TEXT,
  roma TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(track_id, source)
);

CREATE TABLE IF NOT EXISTS playlists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'manual',        -- manual | smart
  rules_json TEXT,
  sort_json TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS playlist_items (
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (playlist_id, track_id)
);

CREATE TABLE IF NOT EXISTS play_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
  played_at TEXT NOT NULL,
  played_ms INTEGER,
  completed INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  columns_json TEXT, sort_json TEXT, filter_json TEXT
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                          -- convert | clip | scan_rg
  payload_json TEXT, status TEXT NOT NULL DEFAULT 'queued',
  progress REAL NOT NULL DEFAULT 0, out_path TEXT, error TEXT,
  created_at TEXT NOT NULL
);
`

/**
 * 基线 schema 版本。SCHEMA（上面那段）就是 v1 的全貌。
 * 之后的任何表/列变更都必须新增一条 MIGRATION，不要直接改 SCHEMA，
 * 否则老用户的曲库会与代码脱节。
 */
export const SCHEMA_VERSION = 3

/**
 * 增量迁移表：{ to: 目标版本, up(db) { ... } }
 * 约定：from = to - 1，必须幂等失败即中止（跑在事务里，抛错整体回滚）。
 */
export const MIGRATIONS = [
  // v2：剪辑工程（M5.2 编辑轨持久化）——保存/继续编辑/导出工程文件
  {
    to: 2,
    up: (db) =>
      db.exec(`
        CREATE TABLE IF NOT EXISTS clip_projects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          track_id INTEGER,
          track_path TEXT NOT NULL,
          track_title TEXT,
          segments_json TEXT NOT NULL,
          opts_json TEXT,
          total_s REAL NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_clip_projects_updated ON clip_projects(updated_at DESC);
      `)
  },
  // v3：封面来源追踪（0.5.0 自动补封面 / 人工改封面）
  // cover_source：itunes | deezer | local | embedded | null
  // cover_manual：1=用户亲自确认过，任何自动流程都不得覆盖
  {
    to: 3,
    up: (db) => {
      const cols = db.prepare("PRAGMA table_info(tracks)").all().map((c) => c.name)
      const add = (name, ddl) => {
        if (!cols.includes(name)) db.exec(`ALTER TABLE tracks ADD ${ddl}`)
      }
      add('cover_source', 'COLUMN cover_source TEXT')
      add('cover_manual', 'COLUMN cover_manual INTEGER NOT NULL DEFAULT 0')
      add('cover_updated_at', 'COLUMN cover_updated_at TEXT')
      add('cover_checked_at', 'COLUMN cover_checked_at TEXT')
      db.exec('CREATE INDEX IF NOT EXISTS idx_tracks_cover ON tracks(cover_path)')
    }
  }
]

/** 现有库里是否已有音匣的表（用来区分「全新空库」和「历史库认领」） */
function hasExistingSchema(db) {
  const row = db
    .prepare("SELECT count(*) AS c FROM sqlite_master WHERE type='table' AND name='tracks'")
    .get()
  return row && row.c > 0
}

/**
 * 把库迁到 SCHEMA_VERSION。
 * - user_version=0（全新库 / M0–M4 历史库）→ 建基线表并认领为 v1，不动任何既有数据
 * - user_version>0 且落后 → 逐级跑 MIGRATIONS，跑之前留 .bak-v{n} 快照
 * @returns {{from:number,to:number,applied:number[],backup:string|null}}
 */
export function migrate(db) {
  const from = db.pragma('user_version', { simple: true })
  if (from > SCHEMA_VERSION) {
    throw new Error(
      `曲库版本 ${from} 高于本程序支持的 ${SCHEMA_VERSION}，请升级音匣后再打开（避免降级损坏数据）`
    )
  }

  // 基线：空库与历史库都走这里（CREATE IF NOT EXISTS 对已有表无副作用）。
  // 注意：基线只代表 v1，认领成 v1 后**还要继续跑增量迁移**，
  // 否则新建的库会「版本号是新的、表却是旧的」（clip_projects 就是这么丢的）。
  if (from === 0) {
    db.exec(SCHEMA)
    db.pragma('user_version = 1')
    return finishMigrations(db, 1, { skipBackup: true })
  }

  return finishMigrations(db, from)
}

/** 从 from 逐级跑增量迁移到 SCHEMA_VERSION */
function finishMigrations(db, from, { skipBackup = false } = {}) {
  const pending = MIGRATIONS.filter((m) => m.to > from).sort((a, b) => a.to - b.to)
  if (!pending.length) return { from, to: from, applied: [], backup: null }

  // 真要改结构了，先落一份快照（刚建的空库没数据，不值得备份）
  let backup = null
  if (!skipBackup && hasExistingSchema(db)) {
    const file = db.name
    backup = `${file}.bak-v${from}-${Date.now()}`
    db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`)
  }

  const applied = []
  for (const m of pending) {
    db.transaction(() => {
      m.up(db)
      db.pragma(`user_version = ${m.to}`)
    })()
    applied.push(m.to)
  }
  return { from, to: applied[applied.length - 1], applied, backup }
}

/** 打开（并初始化）曲库数据库。dataDir 不存在会自动创建。 */
export function openDb(dataDir) {
  mkdirSync(dataDir, { recursive: true })
  const db = new Database(join(dataDir, 'library.db'))
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  const result = migrate(db)
  if (result.applied.length) {
    console.log(`[db] 迁移 v${result.from} → v${result.to}${result.backup ? `（快照 ${result.backup}）` : ''}`)
  }
  return db
}

export function nowIso() {
  return new Date().toISOString()
}
