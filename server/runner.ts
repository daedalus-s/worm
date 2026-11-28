import { EventEmitter } from "node:events";
import type { ProgressEvent, StoredRunEvent } from "@/lib/contracts";
import {
  cancelCloudRun,
  collectRun,
  reattachRun,
  startTailoringRun,
  TailoringError,
  type TailoringResult,
} from "./agent";
import { buildAgentPrompt } from "./prompt";
import * as applications from "./repositories/applications";
import * as runs from "./repositories/runs";

type Controller = { abort: AbortController };

class Runner {
  private emitter = new EventEmitter();
  private controllers = new Map<string, Controller>();
  private queue: { runId: string; reattach: boolean }[] = [];
  private active = 0;

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  private get limit(): number {
    const value = Number.parseInt(process.env.WORM_MAX_CONCURRENT_RUNS ?? "", 10);
    return Number.isFinite(value) && value > 0 ? value : 2;
  }

  enqueue(runId: string, reattach = false): void {
    this.queue.push({ runId, reattach });
    this.pump();
  }

  subscribe(runId: string, listener: (event: StoredRunEvent) => void): () => void {
    this.emitter.on(runId, listener);
    return () => this.emitter.off(runId, listener);
  }

  private emit(runId: string, event: ProgressEvent): void {
    const stored = runs.appendEvent(runId, event);
    this.emitter.emit(runId, stored);
  }

  private pump(): void {
    while (this.active < this.limit && this.queue.length > 0) {
      const next = this.queue.shift()!;
      this.active += 1;
      void this.execute(next.runId, next.reattach).finally(() => {
        this.active -= 1;
        this.controllers.delete(next.runId);
        this.pump();
      });
    }
  }

  private async execute(runId: string, reattach: boolean): Promise<void> {
    const record = runs.get(runId);
    if (!record || record.status === "cancelled") return;

    const controller = new AbortController();
    this.controllers.set(runId, { abort: controller });
    const send = (event: ProgressEvent) => this.emit(runId, event);
    const skipCoverLetter = record.input.skipCoverLetter === true;

    try {
      if (!reattach) runs.markRunning(runId);

      let started: Awaited<ReturnType<typeof reattachRun>>;
      if (reattach && record.agentId && record.cloudRunId) {
        send({ type: "log", message: "Reattaching to the cloud agent after a restart…" });
        started = await reattachRun(record.agentId, record.cloudRunId);
      } else {
        const prompt = buildAgentPrompt({
          jobDescription: record.input.jobDescription,
          company: record.input.company,
          role: record.input.role,
          skipCoverLetter,
        });
        const highPriority = record.input.highPriority === true;
        send({
          type: "log",
          message: highPriority
            ? "Starting a high-priority cloud agent…"
            : process.env.CURSOR_CLOUD_REPO_URL
              ? "Launching a Cursor cloud agent against the connected repo…"
              : "Launching a no-repo Cursor cloud agent…",
        });
        const begun = await startTailoringRun(prompt, { highPriority });
        runs.setAgentIds(runId, {
          agentId: begun.agentId,
          cloudRunId: begun.cloudRunId,
          modelLabel: begun.modelLabel,
        });
        send({ type: "log", message: `Model: ${begun.modelLabel}` });
        send({ type: "agent", agentId: begun.agentId, runId: begun.cloudRunId });
        if (skipCoverLetter) {
          send({ type: "log", message: "Cover letter skipped for this application." });
        }
        started = begun;
      }

      const result = await collectRun(started, { skipCoverLetter }, send, controller.signal);
      this.succeed(runId, record.input, result, send);
    } catch (error) {
      this.fail(runId, error, controller.signal.aborted);
    }
  }

  private succeed(
    runId: string,
    input: NonNullable<ReturnType<typeof runs.get>>["input"],
    result: TailoringResult,
    send: (event: ProgressEvent) => void,
  ): void {
    let applicationId: string | undefined;
    try {
      const application = applications.create({
        company: input.company,
        role: input.role,
        jobDescription: input.jobDescription,
        keywords: result.keywords,
        resumeTex: result.resumeTex,
        coverLetterTex: result.coverLetterTex,
        agentId: result.agentId,
        cloudRunId: result.runId,
        runId,
      });
      applicationId = application.id;
      send({ type: "log", message: "Saved this posting to the application tracker." });
    } catch {
      send({ type: "log", message: "Resume is ready, but saving to the tracker failed." });
    }
    // Append the terminal event before the status flips so a replaying client never misses it.
    send({
      type: "done",
      output: {
        keywords: result.keywords,
        resumeTex: result.resumeTex,
        coverLetterTex: result.coverLetterTex,
      },
      agentId: result.agentId,
      runId: result.runId,
    });
    runs.finish(runId, { status: "succeeded", applicationId });
  }

  private fail(runId: string, error: unknown, aborted: boolean): void {
    const current = runs.get(runId);
    if (current && ["succeeded", "failed", "cancelled"].includes(current.status)) return;
    const message = aborted
      ? "Run cancelled."
      : error instanceof Error
        ? error.message
        : "Unknown agent error.";
    const retryable = error instanceof TailoringError ? error.retryable : undefined;
    this.emit(runId, { type: "error", message, retryable });
    runs.finish(runId, { status: aborted ? "cancelled" : "failed", error: message });
  }

  /** Returns false when the run is unknown or already finished. */
  async cancel(runId: string): Promise<boolean> {
    const record = runs.get(runId);
    if (!record || !["queued", "running"].includes(record.status)) return false;

    const controller = this.controllers.get(runId);
    if (controller) {
      controller.abort.abort();
      return true;
    }

    const queuedAt = this.queue.findIndex((item) => item.runId === runId);
    if (queuedAt >= 0) this.queue.splice(queuedAt, 1);
    if (record.agentId && record.cloudRunId) {
      await cancelCloudRun(record.agentId, record.cloudRunId).catch(() => undefined);
    }
    this.emit(runId, { type: "error", message: "Run cancelled." });
    runs.finish(runId, { status: "cancelled", error: "Run cancelled." });
    return true;
  }

  /** Called on boot: reattach to cloud runs that survived, fail the rest. */
  recoverInterrupted(): void {
    for (const record of runs.listInterrupted()) {
      if (this.controllers.has(record.id) || this.queue.some((i) => i.runId === record.id)) continue;
      if (record.status === "queued") {
        this.enqueue(record.id);
      } else if (record.agentId && record.cloudRunId) {
        this.enqueue(record.id, true);
      } else {
        const message = "Interrupted: the server restarted before the cloud run started.";
        this.emit(record.id, { type: "error", message, retryable: true });
        runs.finish(record.id, { status: "failed", error: message });
      }
    }
  }
}

type Global = typeof globalThis & { __wormRunner?: Runner };

export function getRunner(): Runner {
  const g = globalThis as Global;
  g.__wormRunner ??= new Runner();
  return g.__wormRunner;
}
