import type { TailoredOutput } from "@/lib/contracts";
import { parseAgentOutput } from "./parse";

export type ArtifactSource = {
  listArtifacts(): Promise<{ path: string }[]>;
  downloadArtifact(path: string): Promise<Buffer>;
};

export const OUTPUT_FILES = {
  keywords: "out/keywords.txt",
  cover: "out/cover-letter.tex",
  resume: "out/resume.tex",
} as const;

function normalize(p: string): string {
  return p.replace(/\\/g, "/");
}

function matchKind(p: string): keyof typeof OUTPUT_FILES | null {
  const normalized = normalize(p);
  for (const kind of Object.keys(OUTPUT_FILES) as (keyof typeof OUTPUT_FILES)[]) {
    const file = OUTPUT_FILES[kind];
    if (normalized === file || normalized.endsWith(`/${file}`)) return kind;
  }
  return null;
}

function splitKeywords(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map((item) => item.replace(/^[-*]\s*/, "").trim())
    .filter((item) => item.length > 0 && !item.startsWith("<<<"));
}

/**
 * Prefer the files the agent wrote under out/. Fall back to the marker sections
 * in the final message for any piece that is missing.
 */
export async function extractOutput(
  source: ArtifactSource,
  rawText: string,
  options: { skipCoverLetter?: boolean } = {},
): Promise<TailoredOutput> {
  const parsed = parseAgentOutput(rawText, options);

  const found: Partial<Record<keyof typeof OUTPUT_FILES, string>> = {};
  try {
    const artifacts = await source.listArtifacts();
    for (const artifact of artifacts) {
      const kind = matchKind(artifact.path);
      if (!kind) continue;
      const buffer = await source.downloadArtifact(artifact.path);
      const text = buffer.toString("utf8").trim();
      if (text) found[kind] = text;
    }
  } catch {
    // Artifacts are optional; the final assistant text is the fallback.
  }

  const keywords = found.keywords ? splitKeywords(found.keywords) : parsed.keywords;
  const resumeTex = found.resume || parsed.resumeTex;
  const coverLetterTex = options.skipCoverLetter ? "" : found.cover || parsed.coverLetterTex;

  return { keywords, resumeTex, coverLetterTex };
}
