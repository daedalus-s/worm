import { describe, expect, it } from "vitest";
import { extractOutput, type ArtifactSource } from "@/server/extract";
import { parsePriorityList, selectModel } from "@/server/agent";

const RESUME = "\\documentclass{article}\n\\begin{document}\nR\n\\end{document}";
const COVER = "\\documentclass{article}\n\\begin{document}\nDear Hiring Team, Sincerely\n\\end{document}";

function fake(files: Record<string, string>, fail = false): ArtifactSource {
  return {
    async listArtifacts() {
      if (fail) throw new Error("boom");
      return Object.keys(files).map((path) => ({ path }));
    },
    async downloadArtifact(path) {
      return Buffer.from(files[path]);
    },
  };
}

describe("extractOutput", () => {
  it("prefers files under out/", async () => {
    const out = await extractOutput(
      fake({
        "out/resume.tex": RESUME,
        "out/cover-letter.tex": COVER,
        "out/keywords.txt": "aws, rag",
        "profile/resume-template.tex": "template",
      }),
      "no markers here",
    );
    expect(out).toEqual({ keywords: ["aws", "rag"], resumeTex: RESUME, coverLetterTex: COVER });
  });

  it("falls back to markers for missing pieces", async () => {
    const raw = `<<<KEYWORDS>>>\nk1, k2\n<<<COVER_LETTER_TEX>>>\n${COVER}\n<<<RESUME_TEX>>>\n${RESUME}`;
    const out = await extractOutput(fake({ "workspace/out/resume.tex": "\\documentclass{x}\\end{document}" }), raw);
    expect(out.resumeTex).toBe("\\documentclass{x}\\end{document}");
    expect(out.coverLetterTex).toBe(COVER);
    expect(out.keywords).toEqual(["k1", "k2"]);
  });

  it("survives artifact listing failures", async () => {
    const raw = `<<<KEYWORDS>>>\nk\n<<<COVER_LETTER_TEX>>>\n${COVER}\n<<<RESUME_TEX>>>\n${RESUME}`;
    const out = await extractOutput(fake({}, true), raw);
    expect(out.resumeTex).toBe(RESUME);
  });

  it("ignores the cover letter file when skipped", async () => {
    const out = await extractOutput(
      fake({ "out/resume.tex": RESUME, "out/cover-letter.tex": COVER }),
      "",
      { skipCoverLetter: true },
    );
    expect(out.coverLetterTex).toBe("");
  });
});

describe("model priority", () => {
  it("parses priority lists", () => {
    expect(parsePriorityList("grok-4.7:xhigh, composer-2.5")).toEqual([
      { id: "grok-4.7", effort: "xhigh" },
      { id: "composer-2.5", effort: "default" },
    ]);
  });

  it("picks Grok 4.7 Extra High, not the Fast or High variants", () => {
    const catalog = [
      {
        id: "grok-4.7",
        displayName: "Grok 4.7",
        variants: [
          {
            displayName: "Grok 4.7  High",
            params: [
              { id: "context", value: "500k" },
              { id: "reasoning_effort", value: "high" },
              { id: "fast", value: "false" },
            ],
          },
          {
            displayName: "Grok 4.7  Extra High",
            params: [
              { id: "context", value: "256k" },
              { id: "reasoning_effort", value: "xhigh" },
              { id: "fast", value: "false" },
            ],
          },
          {
            displayName: "Grok 4.7  Extra High Fast",
            params: [
              { id: "context", value: "500k" },
              { id: "reasoning_effort", value: "xhigh" },
              { id: "fast", value: "true" },
            ],
          },
          {
            displayName: "Grok 4.7  Extra High",
            params: [
              { id: "context", value: "500k" },
              { id: "reasoning_effort", value: "xhigh" },
              { id: "fast", value: "false" },
            ],
          },
        ],
      },
    ] as never;
    const picked = selectModel(catalog, parsePriorityList("grok-4.7:xhigh"));
    expect(picked?.label).toBe("Grok 4.7  Extra High");
    expect(picked?.model.params).toEqual([
      { id: "context", value: "500k" },
      { id: "reasoning_effort", value: "xhigh" },
      { id: "fast", value: "false" },
    ]);
  });

  it("picks the first entry present in the catalog", () => {
    const catalog = [{ id: "composer-2.5", displayName: "Composer" }] as never;
    const picked = selectModel(catalog, parsePriorityList("grok-4.7:xhigh,composer-2.5"));
    expect(picked?.model.id).toBe("composer-2.5");
    expect(picked?.label).toContain("fallback");
  });
});
