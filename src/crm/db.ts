import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

// Opens (or creates) the SQLite database and makes sure all tables exist.
// Uses Node's built-in SQLite, so there is no native package to compile on Windows.
export function openDb(path = process.env.CRM_DB_PATH ?? "data/crm.db"): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS leads (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      company     TEXT,
      phone       TEXT NOT NULL UNIQUE,
      email       TEXT,
      source      TEXT,
      stage       TEXT NOT NULL DEFAULT 'New',
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS calls (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      lead_id          INTEGER NOT NULL REFERENCES leads(id),
      duration_minutes INTEGER NOT NULL,
      outcome          TEXT NOT NULL,
      notes            TEXT,
      called_at        TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      lead_id     INTEGER NOT NULL REFERENCES leads(id),
      title       TEXT NOT NULL,
      due_at      TEXT NOT NULL,
      status      TEXT NOT NULL DEFAULT 'open',
      created_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      tool            TEXT NOT NULL,
      input           TEXT NOT NULL,
      result          TEXT NOT NULL,
      changed_fields  TEXT,
      request_text    TEXT,
      created_at      TEXT NOT NULL
    );
  `);
  return db;
}
