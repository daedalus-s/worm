"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ProgressEvent, TailoredOutput } from "@/lib/contracts";
import { copyText, downloadTex, subscribeToRun } from "@/lib/client-utils";
import { Nav } from "./components/Nav";
import { playCompletionSound, unlockCompletionSound } from "./lib/completion-sound";

type Tab = "resume" | "cover";

export default function HomePage() {
  const [jobDescription, setJobDescription] = useState("");
  const [company, setCompany] = useState("");
  const [role, setRole] = useState("");
  const [running, setRunning] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [output, setOutput] = useState<TailoredOutput | null>(null);
  const [tab, setTab] = useState<Tab>("resume");
  const [copied, setCopied] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [highPriority, setHighPriority] = useState(false);
  const [skipCoverLetter, setSkipCoverLetter] = useState(false);

  const activeTex = tab === "resume" ? output?.resumeTex : output?.coverLetterTex;
  const canSubmit = jobDescription.trim().length >= 40 && !running;

  const keywordChips = useMemo(() => output?.keywords.slice(0, 24) ?? [], [output]);

  function pushLog(message: string) {
    setLog((current) => {
      if (current[current.length - 1] === message) return current;
      return [...current.slice(-40), message];
    });
  }

  const unsubscribeRef = useRef<(() => void) | null>(null);

  function attachToRun(id: string) {
    unsubscribeRef.current?.();
    setRunId(id);
    setRunning(true);
    setError(null);
    setOutput(null);
    setLog([]);
    unsubscribeRef.current = subscribeToRun(
      id,
      handleEvent,
      () => {
        setRunning(false);
        unsubscribeRef.current = null;
      },
    );
  }

  useEffect(() => {
    const existing = new URLSearchParams(window.location.search).get("run");
    if (existing) attachToRun(existing);
    return () => unsubscribeRef.current?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function onGenerate(event: React.FormEvent) {
    event.preventDefault();
    setRunning(true);
    setError(null);
    setOutput(null);
    setCopied(null);
    setAgentId(null);
    setRunId(null);
    setLog(["Sending the job description to a Cursor cloud agent…"]);
    void unlockCompletionSound();

    try {
      const response = await fetch("/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobDescription,
          company,
          role,
          highPriority,
          skipCoverLetter,
        }),
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error || `Request failed (${response.status}).`);
      }

      const payload = (await response.json()) as { run: { id: string } };
      window.history.replaceState(null, "", `?run=${payload.run.id}`);
      attachToRun(payload.run.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setRunning(false);
    }
  }

  async function onCancel() {
    if (!runId) return;
    await fetch(`/api/runs/${runId}/cancel`, { method: "POST" }).catch(() => undefined);
  }

  function handleEvent(event: ProgressEvent) {
    switch (event.type) {
      case "log":
        pushLog(event.message);
        break;
      case "agent":
        setAgentId(event.agentId);
        pushLog(
          event.runId
            ? `Agent ${event.agentId} · run ${event.runId}`
            : `Agent ${event.agentId}`,
        );
        break;
      case "status":
        pushLog(`Status: ${event.status}`);
        break;
      case "tool":
        pushLog(`Tool ${event.name}: ${event.status}`);
        break;
      case "error":
        setError(event.message);
        pushLog(event.message);
        break;
      case "done":
        setOutput({
          keywords: event.output.keywords,
          resumeTex: event.output.resumeTex,
          coverLetterTex: event.output.coverLetterTex,
        });
        setAgentId(event.agentId);
        setRunId(event.runId);
        setTab("resume");
        pushLog(
          event.output.coverLetterTex
            ? "Overleaf resume and cover letter are ready."
            : "Overleaf resume is ready. Cover letter was skipped.",
        );
        void playCompletionSound();
        break;
    }
  }

  async function onCopy(label: string, text: string) {
    const ok = await copyText(text);
    setCopied(ok ? label : "failed");
    window.setTimeout(() => setCopied(null), 1800);
  }

  return (
    <main className="shell">
      <header className="masthead">
        <p className="kicker">Sreeniketh Aathreya · application atelier</p>
        <h1>Worm</h1>
        <p className="lede">
          Paste a job description. A Cursor cloud agent extracts keywords from the posting,
          maps them onto your real experience, and returns Overleaf LaTeX you can compile as-is.
        </p>
        <Nav />
      </header>

      <form className="composer" onSubmit={onGenerate}>
        <label className="field">
          <span>Job description</span>
          <textarea
            value={jobDescription}
            onChange={(event) => setJobDescription(event.target.value)}
            placeholder="Paste the full job description here."
            rows={14}
            required
          />
        </label>

        <div className="row">
          <label className="field">
            <span>Company</span>
            <input
              value={company}
              onChange={(event) => setCompany(event.target.value)}
              placeholder="Acme Health"
            />
          </label>
          <label className="field">
            <span>Role title (optional)</span>
            <input
              value={role}
              onChange={(event) => setRole(event.target.value)}
              placeholder="Staff Solutions Architect"
            />
          </label>
        </div>

        <div className="actions">
          <button type="submit" disabled={!canSubmit}>
            {running
              ? "Cloud agent working…"
              : skipCoverLetter
                ? "Write Overleaf resume"
                : "Write Overleaf resume + cover letter"}
          </button>
          {running && runId ? (
            <button type="button" className="ghost" onClick={() => void onCancel()}>
              Cancel run
            </button>
          ) : null}
          <label className="priority-check">
            <input
              type="checkbox"
              checked={highPriority}
              onChange={(event) => setHighPriority(event.target.checked)}
            />
            <span>High priority</span>
          </label>
          <label className="priority-check">
            <input
              type="checkbox"
              checked={skipCoverLetter}
              onChange={(event) => setSkipCoverLetter(event.target.checked)}
            />
            <span>Skip cover letter</span>
          </label>
          <p className="hint">
            High priority uses Grok 4.7 Extra High from your Cursor model catalog. Skip cover letter if you only need a resume.
          </p>
        </div>
      </form>

      {(running || log.length > 0) && (
        <section className="log-panel" aria-live="polite">
          <div className="log-head">
            <h2>Cloud agent</h2>
            {agentId ? <code>{agentId}</code> : null}
          </div>
          <ol>
            {log.map((line, index) => (
              <li key={`${index}-${line}`}>{line}</li>
            ))}
          </ol>
        </section>
      )}

      {error ? <p className="error">{error}</p> : null}

      {output ? (
        <section className="results">
          {keywordChips.length > 0 ? (
            <div className="keywords">
              <h2>Keywords pulled from the posting</h2>
              <ul>
                {keywordChips.map((keyword) => (
                  <li key={keyword}>{keyword}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="tabs">
            <button
              type="button"
              className={tab === "resume" ? "active" : ""}
              onClick={() => setTab("resume")}
            >
              Resume.tex
            </button>
            <button
              type="button"
              className={tab === "cover" ? "active" : ""}
              onClick={() => setTab("cover")}
              disabled={!output.coverLetterTex}
            >
              Cover-letter.tex
            </button>
          </div>

          <div className="toolbar">
            <button
              type="button"
              onClick={() => activeTex && onCopy(tab, activeTex)}
              disabled={!activeTex}
            >
              {copied === tab ? "Copied" : "Copy Overleaf code"}
            </button>
            <button
              type="button"
              onClick={() =>
                activeTex &&
                downloadTex(
                  tab === "resume"
                    ? "SreenikethAathreya_Resume.tex"
                    : "SreenikethAathreya_CoverLetter.tex",
                  activeTex,
                )
              }
              disabled={!activeTex}
            >
              Download .tex
            </button>
            <span className="hint">
              New Overleaf project → paste → compile with pdfLaTeX. Need <code>fontawesome5</code> for the resume.
            </span>
          </div>

          <pre className="tex" key={`${runId ?? agentId ?? "preview"}-${tab}`}>
            {activeTex}
          </pre>
        </section>
      ) : null}
    </main>
  );
}
