import type { DatabaseSync } from "node:sqlite";

/**
 * Схема state.db. Версия хранится в PRAGMA user_version; миграции только добавляются.
 * events — append-only журнал (источник истины для replay), остальное — проекции для быстрого чтения.
 */
/** Колонка могла появиться раньше номера версии: повторное добавление — не ошибка. */
function addColumn(db: DatabaseSync, table: string, name: string, type: string): void {
  const has = db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, name);
  if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
}

const MIGRATIONS: Array<string | ((db: DatabaseSync) => void)> = [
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
  // P3-04: поиск по прошлым сессиям. Индекс ведут триггеры на items, поэтому откат треда и ветки
  // не расходятся с ним. Субагенты, рассуждения и вывод самого поиска не индексируются.
  `
  CREATE TABLE search_docs (
    id        INTEGER PRIMARY KEY,
    item_id   TEXT NOT NULL UNIQUE,
    thread_id TEXT NOT NULL,
    turn_id   TEXT NOT NULL,
    text      TEXT NOT NULL
  );
  CREATE VIRTUAL TABLE search_fts USING fts5(text, content='search_docs', content_rowid='id', tokenize='trigram');

  CREATE TRIGGER search_docs_added AFTER INSERT ON search_docs BEGIN
    INSERT INTO search_fts (rowid, text) VALUES (NEW.id, NEW.text);
  END;
  CREATE TRIGGER search_docs_removed AFTER DELETE ON search_docs BEGIN
    INSERT INTO search_fts (search_fts, rowid, text) VALUES ('delete', OLD.id, OLD.text);
  END;

  CREATE TRIGGER items_search_insert AFTER INSERT ON items
    WHEN NEW.done = 1 AND NEW.type IN ('userMessage', 'agentMessage', 'toolCall') AND (SELECT parent FROM threads WHERE id = NEW.thread_id) IS NULL
  BEGIN
    INSERT INTO search_docs (item_id, thread_id, turn_id, text)
      SELECT id, thread_id, turn_id, replace(replace(text, 'ё', 'е'), 'Ё', 'Е') FROM (
        SELECT NEW.id AS id, NEW.thread_id AS thread_id, NEW.turn_id AS turn_id, CASE NEW.type
      WHEN 'toolCall' THEN CASE WHEN json_extract(NEW.data, '$.tool') = 'session_search' THEN NULL
        ELSE substr(json_extract(NEW.data, '$.content'), 1, 2000) END
      ELSE substr(json_extract(NEW.data, '$.text'), 1, 20000) END AS text
        
      ) WHERE text <> '';
  END;
  CREATE TRIGGER items_search_done AFTER UPDATE OF done ON items
    WHEN OLD.done = 0 AND NEW.done = 1 AND NEW.type IN ('userMessage', 'agentMessage', 'toolCall') AND (SELECT parent FROM threads WHERE id = NEW.thread_id) IS NULL
  BEGIN
    INSERT INTO search_docs (item_id, thread_id, turn_id, text)
      SELECT id, thread_id, turn_id, replace(replace(text, 'ё', 'е'), 'Ё', 'Е') FROM (
        SELECT NEW.id AS id, NEW.thread_id AS thread_id, NEW.turn_id AS turn_id, CASE NEW.type
      WHEN 'toolCall' THEN CASE WHEN json_extract(NEW.data, '$.tool') = 'session_search' THEN NULL
        ELSE substr(json_extract(NEW.data, '$.content'), 1, 2000) END
      ELSE substr(json_extract(NEW.data, '$.text'), 1, 20000) END AS text
        
      ) WHERE text <> '';
  END;
  CREATE TRIGGER items_search_delete AFTER DELETE ON items BEGIN
    DELETE FROM search_docs WHERE item_id = OLD.id;
  END;

  INSERT INTO search_docs (item_id, thread_id, turn_id, text)
      SELECT id, thread_id, turn_id, replace(replace(text, 'ё', 'е'), 'Ё', 'Е') FROM (
        SELECT i.id AS id, i.thread_id AS thread_id, i.turn_id AS turn_id, CASE i.type
      WHEN 'toolCall' THEN CASE WHEN json_extract(i.data, '$.tool') = 'session_search' THEN NULL
        ELSE substr(json_extract(i.data, '$.content'), 1, 2000) END
      ELSE substr(json_extract(i.data, '$.text'), 1, 20000) END AS text
        FROM items i WHERE i.done = 1 AND i.type IN ('userMessage', 'agentMessage', 'toolCall') AND (SELECT parent FROM threads WHERE id = i.thread_id) IS NULL ORDER BY i.rowid
      ) WHERE text <> '';
  `,
  // P5-03: «Интернет» в треде. Текст чужих сайтов в поиск по сессиям не попадает: иначе вредная
  // страница, прочитанная в одном чате, всплывала бы в других
  (db) => {
    addColumn(db, "threads", "web", "INTEGER NOT NULL DEFAULT 0");
    db.exec(`
  DROP TRIGGER items_search_insert;
  DROP TRIGGER items_search_done;
  CREATE TRIGGER items_search_insert AFTER INSERT ON items
    WHEN NEW.done = 1 AND NEW.type IN ('userMessage', 'agentMessage', 'toolCall') AND (SELECT parent FROM threads WHERE id = NEW.thread_id) IS NULL
  BEGIN
    INSERT INTO search_docs (item_id, thread_id, turn_id, text)
      SELECT id, thread_id, turn_id, replace(replace(text, 'ё', 'е'), 'Ё', 'Е') FROM (
        SELECT NEW.id AS id, NEW.thread_id AS thread_id, NEW.turn_id AS turn_id, CASE NEW.type
          WHEN 'toolCall' THEN CASE WHEN json_extract(NEW.data, '$.tool') IN ('session_search', 'web_search', 'web_fetch') THEN NULL
            ELSE substr(json_extract(NEW.data, '$.content'), 1, 2000) END
          ELSE substr(json_extract(NEW.data, '$.text'), 1, 20000) END AS text
      ) WHERE text <> '';
  END;
  CREATE TRIGGER items_search_done AFTER UPDATE OF done ON items
    WHEN OLD.done = 0 AND NEW.done = 1 AND NEW.type IN ('userMessage', 'agentMessage', 'toolCall') AND (SELECT parent FROM threads WHERE id = NEW.thread_id) IS NULL
  BEGIN
    INSERT INTO search_docs (item_id, thread_id, turn_id, text)
      SELECT id, thread_id, turn_id, replace(replace(text, 'ё', 'е'), 'Ё', 'Е') FROM (
        SELECT NEW.id AS id, NEW.thread_id AS thread_id, NEW.turn_id AS turn_id, CASE NEW.type
          WHEN 'toolCall' THEN CASE WHEN json_extract(NEW.data, '$.tool') IN ('session_search', 'web_search', 'web_fetch') THEN NULL
            ELSE substr(json_extract(NEW.data, '$.content'), 1, 2000) END
          ELSE substr(json_extract(NEW.data, '$.text'), 1, 20000) END AS text
      ) WHERE text <> '';
  END;
  `);
  },
  // D-087: режим рассуждений треда; пусто — как настроено у модели
  (db) => addColumn(db, "threads", "effort", "TEXT"),
  // P6-02: расписание. `since` — всё, что должно было запуститься раньше, уже запущено или не нужно
  (db) => {
    db.exec(`
  CREATE TABLE IF NOT EXISTS schedules (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    text       TEXT NOT NULL,
    cwd        TEXT NOT NULL,
    web        INTEGER NOT NULL DEFAULT 0,
    effort     TEXT,
    time       TEXT NOT NULL,
    days       TEXT NOT NULL,
    enabled    INTEGER NOT NULL DEFAULT 1,
    since      TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  `);
    addColumn(db, "threads", "schedule", "TEXT");
    addColumn(db, "threads", "unseen", "INTEGER NOT NULL DEFAULT 0");
    db.exec("CREATE INDEX IF NOT EXISTS threads_schedule ON threads(schedule) WHERE schedule IS NOT NULL");
  },
  // P6-05: до какого хода чат разобран и на каких словах человека держится запись
  (db) => {
    addColumn(db, "threads", "learned", "TEXT");
    addColumn(db, "memory_ledger", "quote", "TEXT");
  },
  // P6-06: почему уборка изменила запись и когда она была
  (db) => {
    addColumn(db, "memory_ledger", "why", "TEXT");
    db.exec("CREATE TABLE IF NOT EXISTS notes (name TEXT PRIMARY KEY, value TEXT NOT NULL)");
  },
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
      const step = MIGRATIONS[v] ?? "";
      if (typeof step === "string") db.exec(step);
      else step(db);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}
