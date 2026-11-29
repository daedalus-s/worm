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

type EffortPreference = "default" | "high" | "xhigh";

type PriorityEntry = { id: string; effort: EffortPreference };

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

function variantEffort(variant: { displayName: string; params?: ModelParameterValue[] }): EffortPreference | "other" {
  const effort = variant.params?.find(
    (param) => param.id === "reasoning_effort" || param.id === "effort",
  );
  if (effort?.value === "xhigh") return "xhigh";
  if (effort?.value === "high") return "high";
  const name = variant.displayName.toLowerCase();
  if (/extra\s*high|\bxhigh\b/.test(name)) return "xhigh";
  if (/\bhigh\b/.test(name)) return "high";
  return "other";
}

function variantIsFast(variant: { displayName: string; params?: ModelParameterValue[] }): boolean {
  const fast = variant.params?.find((param) => param.id === "fast");
  if (fast) return fast.value === "true";
  return /\bfast\b/.test(variant.displayName.toLowerCase());
}

function contextTokens(variant: { params?: ModelParameterValue[] }): number {
  const context = variant.params?.find((param) => param.id === "context")?.value ?? "";
  const match = /(\d+)/.exec(context);
  return match ? Number(match[1]) : 0;
}

function pickVariant(
  model: ModelListItem,
  effort: EffortPreference,
): { params?: ModelParameterValue[]; label: string } {
  const variants = model.variants ?? [];
  if (effort !== "default" && variants.length) {
    const matches = variants.filter((variant) => variantEffort(variant) === effort);
    matches.sort((a, b) => {
      const fastDelta = Number(variantIsFast(a)) - Number(variantIsFast(b));
      if (fastDelta !== 0) return fastDelta;
      return contextTokens(b) - contextTokens(a);
    });
    const best = matches[0];
    if (best) return { params: best.params, label: best.displayName };
  }

  const fallback = variants.find((variant) => variant.isDefault) ?? variants[0];
  if (effort === "default" && fallback) {
    return { params: fallback.params, label: fallback.displayName };
  }

  if (effort !== "default") {
    const effortParam = model.parameters?.find(
      (parameter) => parameter.id === "reasoning_effort" || parameter.id === "effort",
    );
    const wanted = effort === "xhigh" ? "xhigh" : "high";
    const value = effortParam?.values.find((option) => option.value === wanted);
    const fast = model.parameters?.find((parameter) => parameter.id === "fast");
    const fastFalse = fast?.values.find((option) => option.value === "false");
    const params: ModelParameterValue[] = [];
    if (value && effortParam) params.push({ id: effortParam.id, value: value.value });
    if (fastFalse) params.push({ id: "fast", value: fastFalse.value });
    if (params.length) {
      const label = effort === "xhigh" ? "Extra High" : "High";
      return { params, label: `${model.displayName || model.id} ${label}` };
    }
  }

  if (fallback) return { params: fallback.params, label: fallback.displayName };
  return { label: model.displayName || model.id };
}

function parseEffortFlag(flag: string | undefined): EffortPreference {
  const value = flag?.trim().toLowerCase();
  if (value === "xhigh" || value === "extra" || value === "extra-high") return "xhigh";
  if (value === "high") return "high";
  return "default";
}

/** "grok-4.7:xhigh,composer-2.5" -> ordered entries. */
export function parsePriorityList(value: string): PriorityEntry[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [id, flag] = part.split(":");
      return { id: id.trim(), effort: parseEffortFlag(flag) };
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
  const legacy = env.CURSOR_HIGH_PRIORITY_MODEL?.trim();
  if (legacy) return parsePriorityList(`${legacy}:xhigh`);
  return parsePriorityList(`grok-4.7:xhigh,grok-4.6:xhigh,${base}`);
}

/** Pure selection over a catalog: the first priority entry the catalog has wins. */
export function selectModel(
  catalog: ModelListItem[],
  entries: PriorityEntry[],
): ResolvedModel | null {
  for (const [index, entry] of entries.entries()) {
    const found = findModel(catalog, entry.id);
    if (!found) continue;
    const picked = pickVariant(found, entry.effort);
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
