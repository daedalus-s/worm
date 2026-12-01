import { readFileSync } from "node:fs";
import path from "node:path";
import { OUTPUT_FILES } from "./extract";

const PROFILE_DIR = path.join(process.cwd(), "profile");

function readProfile(name: string): string {
  return readFileSync(path.join(PROFILE_DIR, name), "utf8");
}

export function repoContextEnabled(): boolean {
  return Boolean(process.env.CURSOR_CLOUD_REPO_URL?.trim());
}

export function loadProfileBundle(options?: { skipCoverLetter?: boolean }): string {
  const instructions = readProfile("AGENT_INSTRUCTIONS.md");
  const links = readProfile("LINKS.md");
  const experience = readProfile("EXPERIENCE.md");
  const masterResume = readProfile("master-resume.tex");
  const resumeTemplate = readProfile("resume-template.tex");
  const coverTemplate = options?.skipCoverLetter ? "" : readProfile("cover-letter-template.tex");

  return [
    instructions,
    "",
    "## Canonical links",
    links,
    "",
    "## Master resume: primary content source (master-resume.tex)",
    "```latex",
    masterResume,
    "```",
    "",
    "## Experience corpus",
    experience,
    "",
    "## Overleaf resume layout template (resume-template.tex)",
    "```latex",
    resumeTemplate,
    "```",
    ...(options?.skipCoverLetter
      ? []
      : [
          "",
          "## Cover letter Overleaf template (cover-letter-template.tex)",
          "```latex",
          coverTemplate,
          "```",
        ]),
  ].join("\n");
}

/** When the repo is cloned into the VM, point at files instead of inlining them. */
function profilePointers(skipCoverLetter: boolean): string {
  return [
    "# Profile context",
    "This repository is cloned in your workspace. Read these files before writing anything:",
    "- profile/AGENT_INSTRUCTIONS.md (rules, truth rules, output format)",
    "- profile/LINKS.md (canonical links)",
    "- profile/master-resume.tex (master resume: primary content source)",
    "- profile/EXPERIENCE.md (experience corpus)",
    "- profile/resume-template.tex (Overleaf resume layout template)",
    ...(skipCoverLetter ? [] : ["- profile/cover-letter-template.tex (cover letter template)"]),
  ].join("\n");
}

function outputInstructions(skipCoverLetter: boolean): string {
  return [
    "## Output files (mandatory)",
    `Write your results as files in the workspace, then ALSO repeat them in your final message using the markers below.`,
    `- ${OUTPUT_FILES.keywords}: comma separated keywords`,
    skipCoverLetter
      ? `- ${OUTPUT_FILES.cover}: do not create`
      : `- ${OUTPUT_FILES.cover}: the complete Overleaf cover letter`,
    `- ${OUTPUT_FILES.resume}: the complete Overleaf resume`,
  ].join("\n");
}

export function buildAgentPrompt(input: {
  jobDescription: string;
  company?: string;
  role?: string;
  skipCoverLetter?: boolean;
  useRepo?: boolean;
}): string {
  const skip = input.skipCoverLetter === true;
  const useRepo = input.useRepo ?? repoContextEnabled();
  const today = new Date().toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  return [
    useRepo ? profilePointers(skip) : loadProfileBundle({ skipCoverLetter: skip }),
    "",
    "## This application",
    `Today's date: ${today}`,
    input.company
      ? `Target company: ${input.company}. This name OVERRIDES any company mentioned in the job description. The cover letter must address ${input.company}.`
      : "Target company: infer from the job description if present.",
    input.role
      ? `Target role: ${input.role}. This title OVERRIDES any role inferred from the job description. Name this role in the cover letter opening.`
      : "Target role: infer from the job description if present.",
    skip
      ? "Cover letter: SKIP. Do not write a cover letter. Still include the <<<COVER_LETTER_TEX>>> marker, but leave that section empty."
      : "Cover letter: required. Rewrite it from scratch for THIS application. Do not reuse a previous letter, leave COMPANY_NAME, or keep % Paragraph comments. Put <<<COVER_LETTER_TEX>>> before <<<RESUME_TEX>>> so the letter cannot be truncated.",
    "",
    outputInstructions(skip),
    "",
    "## Job description",
    input.jobDescription.trim(),
    "",
    skip
      ? "Produce <<<KEYWORDS>>> then <<<COVER_LETTER_TEX>>> (empty) then <<<RESUME_TEX>>>."
      : "Produce exactly these sections in this order: <<<KEYWORDS>>>, <<<COVER_LETTER_TEX>>> (complete Overleaf cover letter), <<<RESUME_TEX>>> (complete Overleaf resume).",
  ].join("\n");
}
