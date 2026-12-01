import { describe, expect, it } from "vitest";
import { buildAgentPrompt, loadProfileBundle } from "@/server/prompt";

describe("profile bundle", () => {
  it("inlines the master resume ahead of the layout template", () => {
    const bundle = loadProfileBundle();
    const master = bundle.indexOf("## Master resume: primary content source (master-resume.tex)");
    const layout = bundle.indexOf("## Overleaf resume layout template (resume-template.tex)");
    expect(master).toBeGreaterThan(-1);
    expect(layout).toBeGreaterThan(master);
    expect(bundle).toContain("Claude Certified Architect");
  });

  it("points at the master resume when the repo is cloned", () => {
    const prompt = buildAgentPrompt({ jobDescription: "JD", useRepo: true });
    expect(prompt).toContain("profile/master-resume.tex");
    expect(prompt).not.toContain("\\documentclass");
  });
});
