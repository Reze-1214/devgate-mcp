import { Database } from "bun:sqlite";
import * as path from "node:path";
import { ensureDir } from "../utils/paths";

export const CURRENT_SCHEMA_VERSION = 1;

const SCHEMA_SQL_V1 = `
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  command TEXT,
  cwd TEXT NOT NULL,
  exit_code INTEGER,
  duration_ms INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  risk_level TEXT NOT NULL,
  summary TEXT NOT NULL,
  detail TEXT NOT NULL,
  status TEXT NOT NULL,
  user_note TEXT,
  requested_at INTEGER NOT NULL,
  resolved_at INTEGER,
  timeout_sec INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS redactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  rule_type TEXT NOT NULL,
  count INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS kv_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_created_at ON events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status);
`;

interface UserVersionRow {
  user_version: number;
}

export function openDatabase(dbPath: string): Database {
  if (dbPath !== ":memory:") {
    ensureDir(path.dirname(dbPath), 0o700);
  }

  const db = new Database(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");

  runMigrations(db);
  return db;
}

export function runMigrations(db: Database): void {
  const row = db.query<UserVersionRow, []>("PRAGMA user_version").get();
  const currentVersion = row?.user_version ?? 0;

  if (currentVersion >= CURRENT_SCHEMA_VERSION) {
    return;
  }

  const migrate = db.transaction(() => {
    if (currentVersion < 1) {
      db.exec(SCHEMA_SQL_V1);
      db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
    }
  });

  migrate();
}
