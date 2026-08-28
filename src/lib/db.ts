import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (db) return db;
  const file = resolve(process.env.HERMES_OS_DB || "./data/hermes.db");
  mkdirSync(dirname(file), { recursive: true });
  db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

/** Test helper: point the store at a fresh database. */
export function resetDbForTests(file: string): Database.Database {
  db?.close();
  db = null;
  process.env.HERMES_OS_DB = file;
  return getDb();
}

function migrate(d: Database.Database) {
  d.exec(`
    CREATE TABLE IF NOT EXISTS missions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      goal TEXT NOT NULL,
      success_metric TEXT NOT NULL,
      max_budget_usd REAL NOT NULL,
      approval_policy TEXT NOT NULL,
      status TEXT NOT NULL,
      cost_usd REAL NOT NULL DEFAULT 0,
      attempt INTEGER NOT NULL DEFAULT 0,
      blocked_on TEXT,
      pause_reason TEXT,
      failure TEXT,
      retryable INTEGER NOT NULL DEFAULT 1,
      summary TEXT,
      result TEXT,
      metric_achieved INTEGER NOT NULL DEFAULT 0,
      bridge_cursor INTEGER NOT NULL DEFAULT 0,
      runtime_label TEXT,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      kind TEXT NOT NULL,
      payload TEXT NOT NULL,
      ts TEXT NOT NULL,
      UNIQUE (mission_id, seq)
    );
    CREATE INDEX IF NOT EXISTS events_mission_idx ON events(mission_id, id);

    CREATE TABLE IF NOT EXISTS approvals (
      request_id TEXT NOT NULL,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      action TEXT NOT NULL,
      status TEXT NOT NULL,
      auto INTEGER NOT NULL DEFAULT 0,
      decided_by TEXT,
      reason TEXT,
      created_at TEXT NOT NULL,
      decided_at TEXT,
      PRIMARY KEY (mission_id, request_id)
    );

    CREATE TABLE IF NOT EXISTS artifacts (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      content TEXT,
      url TEXT,
      bytes INTEGER NOT NULL DEFAULT 0,
      sha256 TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS artifacts_mission_idx ON artifacts(mission_id);
  `);
}
