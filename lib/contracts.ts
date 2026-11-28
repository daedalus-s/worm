import { z } from "zod";

export type TailoredOutput = {
  keywords: string[];
  resumeTex: string;
  coverLetterTex: string;
};

export type ProgressEvent =
  | { type: "log"; message: string }
  | { type: "agent"; agentId: string; runId?: string }
  | { type: "status"; status: string }
  | { type: "tool"; name: string; status: string }
  | { type: "done"; output: TailoredOutput; agentId: string; runId: string }
  | { type: "error"; message: string; retryable?: boolean };

export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export const ACTIVE_RUN_STATUSES: RunStatus[] = ["queued", "running"];

export type RunInput = {
  jobDescription: string;
  company?: string;
  role?: string;
  highPriority?: boolean;
  skipCoverLetter?: boolean;
};

export type RunSummary = {
  id: string;
  status: RunStatus;
  company: string;
  role: string;
  modelLabel: string | null;
  agentId: string | null;
  cloudRunId: string | null;
  error: string | null;
  applicationId: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type StoredRunEvent = { seq: number; event: ProgressEvent; createdAt: string };

export type ApplicationRecord = {
  id: string;
  company: string;
  role: string;
  jobDescription: string;
  generatedAt: string;
  keywords: string[];
  resumeTex: string;
  coverLetterTex: string;
  responseReceived: boolean;
  responseReceivedAt?: string;
  agentId?: string;
  runId?: string;
};

/** List shape: no job description or LaTeX bodies. */
export type ApplicationSummary = Omit<
  ApplicationRecord,
  "jobDescription" | "resumeTex" | "coverLetterTex"
> & { hasResume: boolean; hasCoverLetter: boolean };

export const MAX_JD_CHARS = 40_000;
export const MIN_JD_CHARS = 40;

export const runInputSchema = z.object({
  jobDescription: z
    .string()
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(MIN_JD_CHARS, "Paste a full job description (at least a few sentences).")
        .max(MAX_JD_CHARS, `Job description is too long (${MAX_JD_CHARS} character max).`),
    ),
  company: z.string().trim().optional(),
  role: z.string().trim().optional(),
  highPriority: z.boolean().optional(),
  skipCoverLetter: z.boolean().optional(),
});

export const applicationPatchSchema = z.object({
  company: z.string().optional(),
  role: z.string().optional(),
  responseReceived: z.boolean().optional(),
  responseReceivedAt: z.string().optional(),
});

export type ApplicationPatch = z.infer<typeof applicationPatchSchema>;
