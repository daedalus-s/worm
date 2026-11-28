import type { DatabaseSync } from "node:sqlite";
import type {
  ApplicationPatch,
  ApplicationRecord,
  ApplicationSummary,
} from "@/lib/contracts";
import { getDb, transaction } from "../db";

export type ApplicationInput = {
  company?: string;
  role?: string;
  jobDescription: string;
  keywords?: string[];
  resumeTex?: string;
  coverLetterTex?: string;
  agentId?: string;
  cloudRunId?: string;
  runId?: string;
  generatedAt?: string;
};

type Row = {
  id: string;
  company: string;
  role: string;
  job_description: string;
  generated_at: string;
  keywords_json: string;
  resume_tex: string;
  cover_letter_tex: string;
  response_received: number;
  response_received_at: string | null;
  agent_id: string | null;
  cloud_run_id: string | null;
};

function parseKeywords(json: string): string[] {
  try {
    const value = JSON.parse(json) as unknown;
    return Array.isArray(value) ? value.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

function toRecord(row: Row): ApplicationRecord {
  const received = row.response_received === 1;
  return {
    id: row.id,
    company: row.company,
    role: row.role,
    jobDescription: row.job_description,
    generatedAt: row.generated_at,
    keywords: parseKeywords(row.keywords_json),
    resumeTex: row.resume_tex,
    coverLetterTex: row.cover_letter_tex,
    responseReceived: received,
    responseReceivedAt: received ? (row.response_received_at ?? undefined) : undefined,
    agentId: row.agent_id ?? undefined,
    runId: row.cloud_run_id ?? undefined,
  };
}

export function listSummaries(db: DatabaseSync = getDb()): ApplicationSummary[] {
  const rows = db
    .prepare(
      `SELECT id, company, role, generated_at, keywords_json, response_received,
              response_received_at, agent_id, cloud_run_id,
              length(resume_tex) > 0 AS has_resume,
              length(cover_letter_tex) > 0 AS has_cover
       FROM applications ORDER BY generated_at DESC`,
    )
    .all() as unknown as (Omit<Row, "job_description" | "resume_tex" | "cover_letter_tex"> & {
    has_resume: number;
    has_cover: number;
  })[];

  return rows.map((row) => {
    const received = row.response_received === 1;
    return {
      id: row.id,
      company: row.company,
      role: row.role,
      generatedAt: row.generated_at,
      keywords: parseKeywords(row.keywords_json),
      responseReceived: received,
      responseReceivedAt: received ? (row.response_received_at ?? undefined) : undefined,
      agentId: row.agent_id ?? undefined,
      runId: row.cloud_run_id ?? undefined,
      hasResume: row.has_resume === 1,
      hasCoverLetter: row.has_cover === 1,
    };
  });
}

export function get(id: string, db: DatabaseSync = getDb()): ApplicationRecord | null {
  const row = db.prepare("SELECT * FROM applications WHERE id = ?").get(id) as unknown as
    | Row
    | undefined;
  return row ? toRecord(row) : null;
}

export function create(input: ApplicationInput, db: DatabaseSync = getDb()): ApplicationRecord {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO applications
      (id, company, role, job_description, generated_at, keywords_json, resume_tex,
       cover_letter_tex, response_received, agent_id, cloud_run_id, run_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
  ).run(
    id,
    input.company?.trim() || "Unspecified",
    input.role?.trim() || "",
    input.jobDescription.trim(),
    input.generatedAt ?? new Date().toISOString(),
    JSON.stringify(input.keywords ?? []),
    input.resumeTex ?? "",
    input.coverLetterTex ?? "",
    input.agentId ?? null,
    input.cloudRunId ?? null,
    input.runId ?? null,
  );
  return get(id, db)!;
}

export function update(
  id: string,
  patch: ApplicationPatch,
  db: DatabaseSync = getDb(),
): ApplicationRecord | null {
  return transaction(db, () => {
    const current = get(id, db);
    if (!current) return null;

    const responseReceived = patch.responseReceived ?? current.responseReceived;
    const company = patch.company?.trim() || current.company;
    const role = patch.role !== undefined ? patch.role.trim() : current.role;
    const receivedAt = responseReceived
      ? (patch.responseReceivedAt ?? current.responseReceivedAt ?? new Date().toISOString())
      : null;

    db.prepare(
      `UPDATE applications SET company = ?, role = ?, response_received = ?,
         response_received_at = ? WHERE id = ?`,
    ).run(company, role, responseReceived ? 1 : 0, receivedAt, id);
    return get(id, db);
  });
}

export function remove(id: string, db: DatabaseSync = getDb()): boolean {
  const result = db.prepare("DELETE FROM applications WHERE id = ?").run(id);
  return Number(result.changes) > 0;
}
