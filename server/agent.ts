import {
  Agent,
  Cursor,
  CursorAgentError,
  type ModelListItem,
  type ModelParameterValue,
  type ModelSelection,
  type Run,
  type SDKAgent,
  type SDKMessage,
} from "@cursor/sdk";
import type { ProgressEvent, TailoredOutput } from "@/lib/contracts";
import { extractOutput } from "./extract";

export type { ProgressEvent } from "@/lib/contracts";

export type TailoringResult = TailoredOutput & {
  agentId: string;
  runId: string;
};

export class TailoringError extends Error {
  constructor(
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "TailoringError";
  }
}

const DEFAULT_MODEL = "composer-2.5";
const CATALOG_TTL_MS = 10 * 60 * 1000;

export type ResolvedModel = { model: ModelSelection; label: string };

type PriorityEntry = { id: string; preferHigh: boolean };

let catalogCache: { at: number; items: ModelListItem[] } | null = null;

export function requireApiKey(): string {
  const apiKey = process.env.CURSOR_API_KEY?.trim();
  if (!apiKey) {
    throw new TailoringError(
      "Missing CURSOR_API_KEY. Create a user key at https://cursor.com/dashboard/api and put it in .env.local.",
    );
  }
  return apiKey;
}

async function loadCatalog(apiKey: string): Promise<ModelListItem[]> {
  if (catalogCache && Date.now() - catalogCache.at < CATALOG_TTL_MS) {
    return catalogCache.items;
  }
  const items = await Cursor.models.list({ apiKey });
  catalogCache = { at: Date.now(), items };
  return items;
}

function findModel(catalog: ModelListItem[], id: string): ModelListItem | undefined {
  const needle = id.toLowerCase();
  return (
    catalog.find((model) => model.id.toLowerCase() === needle) ||
    catalog.find((model) => (model.aliases ?? []).some((alias) => alias.toLowerCase() === needle))
  );
}

function highVariantScore(displayName: string): number {
  const name = displayName.toLowerCase();
  if (/\bxhigh\b/.test(name)) return 50;
  if (!/\bhigh\b/.test(name)) return 0;
  // Prefer "Grok 4.6 High" over "Grok 4.6 High Fast" for high-priority runs.
  return /\bfast\b/.test(name) ? 80 : 90;
}

function pickVariant(
  model: ModelListItem,
  preferHigh: boolean,
): { params?: ModelParameterValue[]; label: string } {
  const variants = model.variants ?? [];
  if (preferHigh && variants.length) {
    let best = variants[0];
    let bestScore = -1;
    for (const variant of variants) {
      const score = highVariantScore(variant.displayName);
      if (score > bestScore) {
        best = variant;
        bestScore = score;
      }
    }
    if (bestScore > 0) return { params: best.params, label: best.displayName };
  }

  const fallback = variants.find((variant) => variant.isDefault) ?? variants[0];
  if (fallback) return { params: fallback.params, label: fallback.displayName };

  if (preferHigh) {
    const effort = model.parameters?.find((parameter) => parameter.id === "effort");
    const high = effort?.values.find((value) => value.value === "high");
    const fast = model.parameters?.find((parameter) => parameter.id === "fast");
    const params: ModelParameterValue[] = [];
    if (high) params.push({ id: "effort", value: high.value });
    const fastTrue = fast?.values.find((value) => value.value === "true");
    if (fastTrue) params.push({ id: "fast", value: fastTrue.value });
    if (params.length) return { params, label: `${model.displayName || model.id} High` };
  }

  return { label: model.displayName || model.id };
}

/** "grok-4.6:high,composer-2.5" -> ordered entries. */
export function parsePriorityList(value: string): PriorityEntry[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [id, flag] = part.split(":");
      return { id: id.trim(), preferHigh: flag?.trim().toLowerCase() === "high" };
    });
}

function priorityList(highPriority: boolean): PriorityEntry[] {
  const env = process.env;
  const base = env.CURSOR_MODEL?.trim() || DEFAULT_MODEL;
  if (!highPriority) {
    return parsePriorityList(env.CURSOR_MODEL_PRIORITY?.trim() || base);
  }
  const configured = env.CURSOR_HIGH_PRIORITY_MODELS?.trim();
  if (configured) return parsePriorityList(configured);
  const legacy = env.CURSOR_HIGH_PRIORITY_MODEL?.trim() || "grok-4.6";
  return parsePriorityList(`${legacy}:high,grok-4.5:high,${base}`);
}

/** Pure selection over a catalog: the first priority entry the catalog has wins. */
export function selectModel(
  catalog: ModelListItem[],
  entries: PriorityEntry[],
): ResolvedModel | null {
  for (const [index, entry] of entries.entries()) {
    const found = findModel(catalog, entry.id);
    if (!found) continue;
    const picked = pickVariant(found, entry.preferHigh);
    return {
      model: {
        id: found.id,
        ...(picked.params !== undefined ? { params: picked.params } : {}),
      },
      label: index > 0 ? `${picked.label} (fallback)` : picked.label,
    };
  }
  return null;
}

export async function resolveModel(apiKey: string, highPriority: boolean): Promise<ResolvedModel> {
  const entries = priorityList(highPriority);
  let catalog: ModelListItem[] = [];
  try {
    catalog = await loadCatalog(apiKey);
  } catch {
    // Fall through to the first configured id if discovery fails.
  }
  const selected = selectModel(catalog, entries);
  if (selected) return selected;
  const first = entries[0]?.id || DEFAULT_MODEL;
  return { model: { id: first }, label: first };
}

function cloudOptions() {
  const repoUrl = process.env.CURSOR_CLOUD_REPO_URL?.trim();
  const startingRef = process.env.CURSOR_CLOUD_REPO_REF?.trim() || "main";
  return {
    repos: repoUrl ? [{ url: repoUrl, startingRef }] : [],
    autoCreatePR: false,
    skipReviewerRequest: true,
    metadata: { app: "worm-resume" },
  };
}

function describeEvent(event: SDKMessage): ProgressEvent | null {
  switch (event.type) {
    case "status":
      return { type: "status", status: event.status };
    case "tool_call":
      return { type: "tool", name: event.name, status: event.status };
    case "thinking":
      return { type: "log", message: "Cloud agent is reasoning over the job description…" };
    case "assistant":
      return { type: "log", message: "Cloud agent is writing Overleaf LaTeX…" };
    default:
      return null;
  }
}

function wrapError(error: unknown): Error {
  if (error instanceof CursorAgentError) {
    const retryable = error.isRetryable === true;
    const hint = retryable ? " This failure looks retryable." : "";
    return new TailoringError(
      `Could not reach the Cursor cloud agent: ${error.message}.${hint}`,
      retryable,
    );
  }
  return error instanceof Error ? error : new Error("Unknown agent error.");
}

export type StartedRun = {
  agent: SDKAgent;
  run: Run;
  agentId: string;
  cloudRunId: string;
  modelLabel: string;
};

/** Create the cloud agent and send the prompt. IDs are available before streaming. */
export async function startTailoringRun(
  prompt: string,
  options: { highPriority?: boolean } = {},
): Promise<StartedRun> {
  const apiKey = requireApiKey();
  const resolved = await resolveModel(apiKey, options.highPriority === true);
  try {
    const agent = await Agent.create({
      apiKey,
      name: options.highPriority ? "Resume tailor (high priority)" : "Resume tailor",
      model: resolved.model,
      cloud: cloudOptions(),
    });
    const run = await agent.send(prompt);
    return {
      agent,
      run,
      agentId: agent.agentId,
      cloudRunId: run.id,
      modelLabel: resolved.label,
    };
  } catch (error) {
    throw wrapError(error);
  }
}

/** Reattach to a run that was started by a previous process. */
export async function reattachRun(
  agentId: string,
  cloudRunId: string,
): Promise<{ agent: SDKAgent; run: Run }> {
  const apiKey = requireApiKey();
  try {
    const agent = await Agent.resume(agentId, { apiKey });
    const run = await Agent.getRun(cloudRunId, { runtime: "cloud", agentId, apiKey });
    return { agent, run };
  } catch (error) {
    throw wrapError(error);
  }
}

export async function cancelCloudRun(agentId: string, cloudRunId: string): Promise<void> {
  const apiKey = requireApiKey();
  await Agent.cancelRun(cloudRunId, { runtime: "cloud", agentId, apiKey });
}

/** Stream progress, wait for the result, and extract the documents. Closes the agent. */
export async function collectRun(
  started: { agent: SDKAgent; run: Run },
  options: { skipCoverLetter?: boolean },
  onProgress: (event: ProgressEvent) => void,
  signal?: AbortSignal,
): Promise<TailoringResult> {
  const { agent, run } = started;
  try {
    const onAbort = () => {
      if (run.supports("cancel")) void run.cancel().catch(() => undefined);
    };
    if (signal?.aborted) onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });

    if (run.supports("stream")) {
      try {
        for await (const event of run.stream()) {
          if (signal?.aborted) break;
          const progress = describeEvent(event);
          if (progress) onProgress(progress);
        }
      } catch (error) {
        if (!signal?.aborted) throw error;
      }
    }

    const result = await run.wait();
    if (result.status === "error") {
      throw new TailoringError(result.error?.message || `Cloud agent run ${result.id} failed.`);
    }
    if (result.status === "cancelled") {
      throw new TailoringError("The cloud agent run was cancelled.");
    }

    const output = await extractOutput(agent, result.result ?? "", {
      skipCoverLetter: options.skipCoverLetter,
    });

    if (!output.resumeTex) {
      throw new TailoringError(
        "The cloud agent finished but did not return a complete Overleaf resume. Try again with a shorter job description.",
        true,
      );
    }
    if (!options.skipCoverLetter && !output.coverLetterTex) {
      throw new TailoringError(
        "The cloud agent finished but did not return a complete Overleaf cover letter. Try again, or skip the cover letter.",
        true,
      );
    }

    return { ...output, agentId: agent.agentId, runId: result.id };
  } catch (error) {
    throw wrapError(error);
  } finally {
    try {
      agent.close();
    } catch {
      // Ignore close failures.
    }
  }
}
