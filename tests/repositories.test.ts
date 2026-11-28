import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "@/server/db";
import * as applications from "@/server/repositories/applications";
import * as runs from "@/server/repositories/runs";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "worm-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("migrations and legacy import", () => {
  it("imports applications.json once and renames it", () => {
    const legacy = [
      {
        id: "a1",
        company: "Acme",
        role: "SA",
        jobDescription: "jd",
        generatedAt: "2026-01-01T00:00:00.000Z",
        keywords: ["x"],
        resumeTex: "r",
        coverLetterTex: "",
        responseReceived: true,
        responseReceivedAt: "2026-01-02T00:00:00.000Z",
      },
      { bogus: true },
    ];
    writeFileSync(path.join(dir, "applications.json"), JSON.stringify(legacy));

    const db = openDatabase(path.join(dir, "worm.db"));
    const list = applications.listSummaries(db);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "a1", responseReceived: true, hasResume: true, hasCoverLetter: false });
    expect(existsSync(path.join(dir, "applications.json"))).toBe(false);
    expect(existsSync(path.join(dir, "applications.json.migrated"))).toBe(true);
    db.close();

    const again = openDatabase(path.join(dir, "worm.db"));
    expect(applications.listSummaries(again)).toHaveLength(1);
    again.close();
  });
});

describe("applications repository", () => {
  it("creates, updates, gets, and removes", () => {
    const db = openDatabase(path.join(dir, "worm.db"));
    const created = applications.create({ jobDescription: " jd ", company: "Acme" }, db);
    expect(created.jobDescription).toBe("jd");

    const updated = applications.update(created.id, { responseReceived: true }, db);
    expect(updated?.responseReceived).toBe(true);
    expect(updated?.responseReceivedAt).toBeTruthy();

    const cleared = applications.update(created.id, { responseReceived: false }, db);
    expect(cleared?.responseReceivedAt).toBeUndefined();

    expect(applications.remove(created.id, db)).toBe(true);
    expect(applications.get(created.id, db)).toBeNull();
    db.close();
  });
});

describe("runs repository", () => {
  it("orders events and tracks lifecycle", () => {
    const db = openDatabase(path.join(dir, "worm.db"));
    const run = runs.create({ jobDescription: "jd", company: "Acme" }, db);
    expect(run.status).toBe("queued");
    expect(runs.listInterrupted(db)).toHaveLength(1);

    runs.markRunning(run.id, "Composer", db);
    runs.appendEvent(run.id, { type: "log", message: "one" }, db);
    runs.appendEvent(run.id, { type: "log", message: "two" }, db);
    runs.appendEvent(run.id, { type: "log", message: "three" }, db);

    expect(runs.eventsAfter(run.id, 0, db).map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(runs.eventsAfter(run.id, 2, db).map((e) => e.seq)).toEqual([3]);

    runs.setAgentIds(run.id, { agentId: "bc-1", cloudRunId: "run-1" }, db);
    runs.finish(run.id, { status: "failed", error: "nope" }, db);
    const done = runs.get(run.id, db)!;
    expect(done).toMatchObject({ status: "failed", agentId: "bc-1", modelLabel: "Composer", error: "nope" });
    expect(runs.listInterrupted(db)).toHaveLength(0);
    db.close();
  });
});
