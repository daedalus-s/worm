import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseAgentOutput } from "@/server/parse";

const RESUME = "\\documentclass{article}\n\\begin{document}\n\\section{Work Experience}\nResume body\n\\end{document}";
const COVER = "\\documentclass{article}\n\\begin{document}\nDear Hiring Team,\nBody\nSincerely,\nName\n\\end{document}";

function compose(keywords: string, cover: string, resume: string): string {
  return `<<<KEYWORDS>>>\n${keywords}\n<<<COVER_LETTER_TEX>>>\n${cover}\n<<<RESUME_TEX>>>\n${resume}`;
}

describe("parseAgentOutput", () => {
  it("parses all three marked sections", () => {
    const out = parseAgentOutput(compose("aws, rag, python", COVER, RESUME));
    expect(out.keywords).toEqual(["aws", "rag", "python"]);
    expect(out.resumeTex).toBe(RESUME);
    expect(out.coverLetterTex).toBe(COVER);
  });

  it("strips fenced blocks", () => {
    const out = parseAgentOutput(
      compose("a, b", "```latex\n" + COVER + "\n```", "```latex\n" + RESUME + "\n```"),
    );
    expect(out.resumeTex).toBe(RESUME);
    expect(out.coverLetterTex).toBe(COVER);
  });

  it("falls back to unmarked documents", () => {
    const out = parseAgentOutput(`${RESUME}\n\n${COVER}`);
    expect(out.resumeTex).toBe(RESUME);
    expect(out.coverLetterTex).toBe(COVER);
  });

  it("rejects a stub cover letter", () => {
    const stub = "\\documentclass{article}\n\\begin{document}\nCOMPANY\\_NAME\n\\end{document}";
    const out = parseAgentOutput(compose("a", stub, RESUME));
    expect(out.coverLetterTex).toBe("");
  });

  it("skips the cover letter when asked", () => {
    const out = parseAgentOutput(compose("a", COVER, RESUME), { skipCoverLetter: true });
    expect(out.coverLetterTex).toBe("");
    expect(out.resumeTex).toBe(RESUME);
  });

  it("returns empty output when there are no markers or documents", () => {
    expect(parseAgentOutput("nothing useful")).toEqual({
      keywords: [],
      resumeTex: "",
      coverLetterTex: "",
    });
  });

  const legacy = ["applications.json", "applications.json.migrated"]
    .map((name) => path.join(process.cwd(), "data", name))
    .find((file) => existsSync(file));

  it.skipIf(!legacy)("round-trips saved real outputs", () => {
    const records = JSON.parse(readFileSync(legacy!, "utf8")) as {
      resumeTex?: string;
      coverLetterTex?: string;
    }[];
    for (const record of records) {
      if (!record.resumeTex) continue;
      const out = parseAgentOutput(compose("x", record.coverLetterTex ?? "", record.resumeTex));
      expect(out.resumeTex).toBe(record.resumeTex.trim());
    }
  });
});
