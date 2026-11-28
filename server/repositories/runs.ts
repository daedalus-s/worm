import type { DatabaseSync } from "node:sqlite";
import type { ProgressEvent, RunInput, RunStatus, RunSummary, StoredRunEvent } from "@/lib/contracts";
import { getDb, transaction } from "../db";

type RunRow = {
  id: string;
  status: RunStatus;
  input_json: string;
  model_label: string | null;
  agent_id: string | null;
  cloud_run_id: string | null;
  error: string | null;
  application_id: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

export type RunRecord = RunSummary & { input: RunInput };

function toRecord(row: RunRow): RunRecord {
  const input = JSON.parse(row.input_json) as RunInput;
  return {
    id: row.id,
    status: row.status,
    company: input.company?.trim() || "Unspecified",
    role: input.role?.trim() || "",
    modelLabel: row.model_label,
    agentId: row.agent_id,
    cloudRunId: row.cloud_run_id,
    error: row.error,
    applicationId: row.application_id,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    input,
  };
}

export function toSummary(record: RunRecord): RunSummary {
  const { input: _input, ...summary } = record;
  void _input;
  return summary;
}

export function create(input: RunInput, db: DatabaseSync = getDb()): RunRecord {
  const id = crypto.randomUUID();
  db.prepare(
    "INSERT INTO runs (id, status, input_json, created_at) VALUES (?, 'queued', ?, ?)",
  ).run(id, JSON.stringify(input), new Date().toISOString());
  return get(id, db)!;
}

export function get(id: string, db: DatabaseSync = getDb()): RunRecord | null {
  const row = db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as unknown as
    | RunRow
    | undefined;
  return row ? toRecord(row) : null;
}

export function markRunning(id: string, modelLabel?: string, db: DatabaseSync = getDb()): void {
  db.prepare(
    "UPDATE runs SET status = 'running', started_at = ?, model_label = COALESCE(?, model_label) WHERE id = ?",
  ).run(new Date().toISOString(), modelLabel ?? null, id);
}

export function setAgentIds(
  id: string,
  ids: { agentId?: string; cloudRunId?: string; modelLabel?: string },
  db: DatabaseSync = getDb(),
): void {
  db.prepare(
    `UPDATE runs SET agent_id = COALESCE(?, agent_id), cloud_run_id = COALESCE(?, cloud_run_id),
       model_label = COALESCE(?, model_label) WHERE id = ?`,
  ).run(ids.agentId ?? null, ids.cloudRunId ?? null, ids.modelLabel ?? null, id);
}

export function appendEvent(
  runId: string,
  event: ProgressEvent,
  db: DatabaseSync = getDb(),
): StoredRunEvent {
  return transaction(db, () => {
    const row = db
      .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM run_events WHERE run_id = ?")
      .get(runId) as unknown as { next: number };
    const createdAt = new Date().toISOString();
    db.prepare(
      "INSERT INTO run_events (run_id, seq, type, payload_json, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run(runId, row.next, event.type, JSON.stringify(event), createdAt);
    return { seq: row.next, event, createdAt };
  });
}

export function eventsAfter(
  runId: string,
  after = 0,
  db: DatabaseSync = getDb(),
): StoredRunEvent[] {
  const rows = db
    .prepare(
      "SELECT seq, payload_json, created_at FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq",
    )
    .all(runId, after) as unknown as { seq: number; payload_json: string; created_at: string }[];
  return rows.map((row) => ({
    seq: row.seq,
    event: JSON.parse(row.payload_json) as ProgressEvent,
    createdAt: row.created_at,
  }));
}

export function finish(
  id: string,
  result: { status: Extract<RunStatus, "succeeded" | "failed" | "cancelled">; error?: string; applicationId?: string },
  db: DatabaseSync = getDb(),
): void {
  db.prepare(
    `UPDATE runs SET status = ?, error = ?, application_id = COALESCE(?, application_id),
       finished_at = ? WHERE id = ?`,
  ).run(
    result.status,
    result.error ?? null,
    result.applicationId ?? null,
    new Date().toISOString(),
    id,
  );
}

export function listRecent(limit = 50, db: DatabaseSync = getDb()): RunRecord[] {
  const rows = db
    .prepare("SELECT * FROM runs ORDER BY created_at DESC LIMIT ?")
    .all(limit) as unknown as RunRow[];
  return rows.map(toRecord);
}

/** Runs that were queued or running when the process last stopped. */
export function listInterrupted(db: DatabaseSync = getDb()): RunRecord[] {
  const rows = db
    .prepare("SELECT * FROM runs WHERE status IN ('queued', 'running') ORDER BY created_at")
    .all() as unknown as RunRow[];
  return rows.map(toRecord);
}
