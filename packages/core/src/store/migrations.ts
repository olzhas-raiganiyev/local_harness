import type { DatabaseSync } from "node:sqlite";

/**
 * Схема state.db. Версия хранится в PRAGMA user_version; миграции только добавляются.
 * events — append-only журнал (источник истины для replay), остальное — проекции для быстрого чтения.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE threads (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    cwd         TEXT NOT NULL,
    model       TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    archived    INTEGER NOT NULL DEFAULT 0,
    forked_from TEXT,
    last_seq    INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE events (
    thread_id TEXT NOT NULL REFERENCES threads(id),
    seq       INTEGER NOT NULL,
    type      TEXT NOT NULL,
    at        TEXT NOT NULL,
    data      TEXT NOT NULL,
    PRIMARY KEY (thread_id, seq)
  ) WITHOUT ROWID;

  CREATE TABLE turns (
    id         TEXT PRIMARY KEY,
    thread_id  TEXT NOT NULL REFERENCES threads(id),
    status     TEXT NOT NULL,
    mode       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    started_at TEXT,
    ended_at   TEXT,
    error      TEXT
  );
  CREATE INDEX turns_by_status ON turns(thread_id, status, created_at);

  CREATE TABLE inbox (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id   TEXT NOT NULL REFERENCES threads(id),
    turn_id     TEXT NOT NULL REFERENCES turns(id),
    mode        TEXT NOT NULL,
    text        TEXT NOT NULL,
    attachments TEXT,
    created_at  TEXT NOT NULL,
    consumed_at TEXT
  );
  CREATE INDEX inbox_pending ON inbox(turn_id) WHERE consumed_at IS NULL;

  CREATE TABLE items (
    id        TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES threads(id),
    turn_id   TEXT NOT NULL REFERENCES turns(id),
    step      INTEGER NOT NULL,
    ord       INTEGER NOT NULL,
    type      TEXT NOT NULL,
    done      INTEGER NOT NULL DEFAULT 0,
    data      TEXT NOT NULL
  );
  CREATE INDEX items_by_thread ON items(thread_id, ord);
  `,
  // P2-07: режим агента треда (build / plan)
  `ALTER TABLE threads ADD COLUMN mode TEXT NOT NULL DEFAULT 'build';`,
  // P2-08: дочерний тред субагента — JSON {threadId, itemId} родителя
  `ALTER TABLE threads ADD COLUMN parent TEXT;`,
  // P2-09: git worktree треда — JSON Worktree
  `ALTER TABLE threads ADD COLUMN worktree TEXT;`,
  // P3-03: журнал памяти — только дозапись (это держат триггеры); тексты файлов целиком: они короткие
  `
  CREATE TABLE memory_ledger (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    at           TEXT NOT NULL,
    path         TEXT NOT NULL,
    action       TEXT NOT NULL,
    source       TEXT NOT NULL,
    before       TEXT,
    after        TEXT,
    entry_before TEXT,
    entry_after  TEXT,
    thread_id    TEXT,
    turn_id      TEXT,
    item_id      TEXT,
    revert_to    INTEGER
  );
  CREATE INDEX memory_ledger_by_path ON memory_ledger(path, id);
  CREATE TRIGGER memory_ledger_no_update BEFORE UPDATE ON memory_ledger
    BEGIN SELECT RAISE(ABORT, 'memory_ledger: только дозапись'); END;
  CREATE TRIGGER memory_ledger_no_delete BEFORE DELETE ON memory_ledger
    BEGIN SELECT RAISE(ABORT, 'memory_ledger: только дозапись'); END;
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export function migrate(db: DatabaseSync): void {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  const from = row.user_version;
  if (from > SCHEMA_VERSION) {
    throw new Error(`state.db новее кода: схема ${from}, код знает до ${SCHEMA_VERSION}`);
  }
  for (let v = from; v < SCHEMA_VERSION; v++) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(MIGRATIONS[v] ?? "");
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}
