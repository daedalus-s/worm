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
    expect(parsePriorityList("grok-4.6:high, composer-2.5")).toEqual([
      { id: "grok-4.6", preferHigh: true },
      { id: "composer-2.5", preferHigh: false },
    ]);
  });

  it("picks the first entry present in the catalog", () => {
    const catalog = [{ id: "composer-2.5", displayName: "Composer" }] as never;
    const picked = selectModel(catalog, parsePriorityList("grok-4.6:high,composer-2.5"));
    expect(picked?.model.id).toBe("composer-2.5");
    expect(picked?.label).toContain("fallback");
  });
});
