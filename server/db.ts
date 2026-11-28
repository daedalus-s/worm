import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";

type Migration = (db: DatabaseSync) => void;

const MIGRATIONS: Migration[] = [
  (db) => {
    db.exec(`
      CREATE TABLE runs (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        input_json TEXT NOT NULL,
        model_label TEXT,
        agent_id TEXT,
        cloud_run_id TEXT,
        error TEXT,
        application_id TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX runs_created_idx ON runs (created_at DESC);

      CREATE TABLE run_events (
        run_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (run_id, seq)
      );

      CREATE TABLE applications (
        id TEXT PRIMARY KEY,
        company TEXT NOT NULL,
        role TEXT NOT NULL,
        job_description TEXT NOT NULL,
        generated_at TEXT NOT NULL,
        keywords_json TEXT NOT NULL,
        resume_tex TEXT NOT NULL,
        cover_letter_tex TEXT NOT NULL,
        response_received INTEGER NOT NULL DEFAULT 0,
        response_received_at TEXT,
        agent_id TEXT,
        cloud_run_id TEXT,
        run_id TEXT
      );
      CREATE INDEX applications_generated_idx ON applications (generated_at DESC);
    `);
  },
];

const LEGACY_JSON = "applications.json";

type Global = typeof globalThis & { __wormDb?: { path: string; db: DatabaseSync } };

export function dataDir(): string {
  return process.env.WORM_DATA_DIR?.trim() || path.join(process.cwd(), "data");
}

export function migrate(db: DatabaseSync): void {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  const row = db.prepare("SELECT MAX(version) AS v FROM schema_version").get() as
    | { v: number | null }
    | undefined;
  let current = row?.v ?? 0;
  while (current < MIGRATIONS.length) {
    db.exec("BEGIN");
    try {
      MIGRATIONS[current](db);
      current += 1;
      db.prepare("INSERT INTO schema_version (version) VALUES (?)").run(current);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}

/** Run `fn` inside a transaction. */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Import the legacy JSON file once, in a single transaction, then rename it. */
export function importLegacyJson(db: DatabaseSync, dir: string): number {
  const file = path.join(dir, LEGACY_JSON);
  if (!existsSync(file)) return 0;

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return 0;
  }
  if (!Array.isArray(parsed)) return 0;

  const insert = db.prepare(`
    INSERT OR IGNORE INTO applications
      (id, company, role, job_description, generated_at, keywords_json, resume_tex,
       cover_letter_tex, response_received, response_received_at, agent_id, cloud_run_id, run_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let count = 0;
  transaction(db, () => {
    for (const item of parsed as Record<string, unknown>[]) {
      if (
        !item ||
        typeof item.id !== "string" ||
        typeof item.company !== "string" ||
        typeof item.jobDescription !== "string" ||
        typeof item.generatedAt !== "string"
      ) {
        continue;
      }
      const received = item.responseReceived === true;
      insert.run(
        item.id,
        item.company,
        typeof item.role === "string" ? item.role : "",
        item.jobDescription,
        item.generatedAt,
        JSON.stringify(Array.isArray(item.keywords) ? item.keywords : []),
        typeof item.resumeTex === "string" ? item.resumeTex : "",
        typeof item.coverLetterTex === "string" ? item.coverLetterTex : "",
        received ? 1 : 0,
        received && typeof item.responseReceivedAt === "string" ? item.responseReceivedAt : null,
        typeof item.agentId === "string" ? item.agentId : null,
        typeof item.runId === "string" ? item.runId : null,
        null,
      );
      count += 1;
    }
  });

  renameSync(file, `${file}.migrated`);
  return count;
}

export function openDatabase(file: string): DatabaseSync {
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  migrate(db);
  importLegacyJson(db, path.dirname(file));
  return db;
}

/** Singleton cached on globalThis so dev hot reloads do not open extra connections. */
export function getDb(): DatabaseSync {
  const g = globalThis as Global;
  const file = path.join(dataDir(), "worm.db");
  if (g.__wormDb && g.__wormDb.path === file) return g.__wormDb.db;
  const db = openDatabase(file);
  g.__wormDb = { path: file, db };
  return db;
}
