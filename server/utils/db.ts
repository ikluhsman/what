import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

let db: DatabaseSync | undefined

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  retention_hours INTEGER NOT NULL DEFAULT 168,
  keyterms TEXT NOT NULL DEFAULT '',
  session_version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, started_at);
CREATE TABLE IF NOT EXISTS segments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  speaker INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_segments_conversation ON segments(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_segments_user_time ON segments(user_id, created_at);
CREATE TABLE IF NOT EXISTS usage (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  seconds INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
CREATE TABLE IF NOT EXISTS voiceprints (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  embedding BLOB NOT NULL,
  seconds REAL NOT NULL,
  shared INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS live_shares (
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, viewer_id)
);
`

// Columns added after the first release. SQLite has no ADD COLUMN IF NOT EXISTS.
const ADDED_COLUMNS: [table: string, column: string, definition: string][] = [
  ['users', 'voice_labels', 'INTEGER NOT NULL DEFAULT 1'],
  ['users', 'sound_labels', 'INTEGER NOT NULL DEFAULT 1'],
  ['segments', 'speaker_name', 'TEXT']
]

function addMissingColumns(d: DatabaseSync) {
  for (const [table, column, definition] of ADDED_COLUMNS) {
    const have = d.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
    if (!have.some(c => c.name === column)) d.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
  }
}

export function useDb(): DatabaseSync {
  if (db) return db
  const dir = appConfig().dataDir
  mkdirSync(dir, { recursive: true })
  db = new DatabaseSync(join(dir, 'what.sqlite'))
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
  db.exec(SCHEMA)
  addMissingColumns(db)
  return db
}

export interface UserRow {
  id: number
  username: string
  password_hash: string
  is_admin: number
  retention_hours: number
  keyterms: string
  voice_labels: number
  sound_labels: number
  session_version: number
  created_at: number
}

export function findUserById(id: number): UserRow | undefined {
  return useDb().prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined
}

export function findUserByUsername(username: string): UserRow | undefined {
  return useDb().prepare('SELECT * FROM users WHERE username = ?').get(username) as UserRow | undefined
}

/** Delete transcript text older than each user's retention setting. */
export function purgeExpired(now = Date.now()): { segments: number, conversations: number } {
  const d = useDb()
  const seg = d.prepare(`
    DELETE FROM segments WHERE id IN (
      SELECT s.id FROM segments s JOIN users u ON u.id = s.user_id
      WHERE s.created_at < ? - u.retention_hours * 3600000
    )`).run(now)
  const conv = d.prepare(`
    DELETE FROM conversations WHERE id IN (
      SELECT c.id FROM conversations c JOIN users u ON u.id = c.user_id
      WHERE c.started_at < ? - u.retention_hours * 3600000
        AND NOT EXISTS (SELECT 1 FROM segments s WHERE s.conversation_id = c.id)
    )`).run(now)
  // Usage counters only matter for the current day.
  d.prepare('DELETE FROM usage WHERE day < ?').run(new Date(now - 3 * 86400000).toISOString().slice(0, 10))
  return { segments: Number(seg.changes), conversations: Number(conv.changes) }
}
