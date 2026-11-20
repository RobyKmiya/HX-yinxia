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

/** 打开（并初始化）曲库数据库。dataDir 不存在会自动创建。 */
export function openDb(dataDir) {
  mkdirSync(dataDir, { recursive: true })
  const db = new Database(join(dataDir, 'library.db'))
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.exec(SCHEMA)
  return db
}

export function nowIso() {
  return new Date().toISOString()
}
