"use client";

import { useEffect, useMemo, useState } from "react";
import { Nav } from "../components/Nav";
import type { ApplicationRecord, ApplicationSummary } from "@/lib/contracts";
import { copyText, downloadTex, formatDate } from "@/lib/client-utils";

function ApplicationDetail({
  summary,
  onPatch,
}: {
  summary: ApplicationSummary;
  onPatch: (id: string, body: Record<string, unknown>) => Promise<void>;
}) {
  const [detail, setDetail] = useState<ApplicationRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const response = await fetch(`/api/applications/${summary.id}`);
        if (!response.ok) throw new Error("Could not load that application.");
        const payload = (await response.json()) as { application: ApplicationRecord };
        if (!cancelled) setDetail(payload.application);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load details.");
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [summary.id]);

  if (error) return <p className="error">{error}</p>;
  if (!detail) return <p className="hint">Loading…</p>;

  const prefix = detail.company.replace(/\s+/g, "_");

  async function onCopy(label: string, text: string) {
    const ok = await copyText(text);
    setCopied(ok ? label : null);
    window.setTimeout(() => setCopied(null), 1800);
  }

  return (
    <div className="tracker-body">
      <div className="row">
        <label className="field">
          <span>Company</span>
          <input
            defaultValue={detail.company}
            onBlur={(event) => {
              if (event.target.value.trim() !== summary.company) {
                void onPatch(summary.id, { company: event.target.value });
              }
            }}
          />
        </label>
        <label className="field">
          <span>Role</span>
          <input
            defaultValue={detail.role}
            onBlur={(event) => {
              if (event.target.value.trim() !== summary.role) {
                void onPatch(summary.id, { role: event.target.value });
              }
            }}
          />
        </label>
      </div>

      <label className="field">
        <span>Job description</span>
        <textarea readOnly value={detail.jobDescription} rows={12} />
      </label>

      <div className="row">
        <label className="field">
          <span>Resume LaTeX</span>
          {detail.resumeTex ? (
            <textarea readOnly className="tex-field" value={detail.resumeTex} rows={16} />
          ) : (
            <p className="hint">No resume source was saved for this row.</p>
          )}
        </label>
        <label className="field">
          <span>Cover letter LaTeX</span>
          {detail.coverLetterTex ? (
            <textarea readOnly className="tex-field" value={detail.coverLetterTex} rows={16} />
          ) : (
            <p className="hint">No cover letter was saved for this row.</p>
          )}
        </label>
      </div>

      <p className="hint">
        Generated {formatDate(detail.generatedAt)}
        {detail.agentId ? ` · ${detail.agentId}` : ""}
        {summary.responseReceived && summary.responseReceivedAt
          ? ` · response ${formatDate(summary.responseReceivedAt)}`
          : ""}
      </p>

      <div className="toolbar">
        <button
          type="button"
          disabled={!detail.resumeTex}
          onClick={() => void onCopy("resume", detail.resumeTex)}
        >
          {copied === "resume" ? "Copied" : "Copy resume LaTeX"}
        </button>
        <button
          type="button"
          disabled={!detail.coverLetterTex}
          onClick={() => void onCopy("cover", detail.coverLetterTex)}
        >
          {copied === "cover" ? "Copied" : "Copy cover letter LaTeX"}
        </button>
        <button
          type="button"
          disabled={!detail.resumeTex}
          onClick={() => downloadTex(`${prefix}_Resume.tex`, detail.resumeTex)}
        >
          Download resume.tex
        </button>
        <button
          type="button"
          disabled={!detail.coverLetterTex}
          onClick={() => downloadTex(`${prefix}_CoverLetter.tex`, detail.coverLetterTex)}
        >
          Download cover letter.tex
        </button>
      </div>
    </div>
  );
}

export default function TrackerPage() {
  const [applications, setApplications] = useState<ApplicationSummary[]>([]);
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/applications");
      if (!response.ok) throw new Error("Could not load the tracker.");
      const payload = (await response.json()) as { applications: ApplicationSummary[] };
      setApplications(payload.applications);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the tracker.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return applications;
    return applications.filter((application) =>
      [application.company, application.role, application.keywords.join(" "), application.generatedAt]
        .join("\n")
        .toLowerCase()
        .includes(needle),
    );
  }, [applications, query]);

  async function patchApplication(id: string, body: Record<string, unknown>) {
    const response = await fetch(`/api/applications/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      setError("Could not update that row.");
      return;
    }
    const payload = (await response.json()) as { application: ApplicationRecord };
    const { jobDescription: _jd, resumeTex, coverLetterTex, ...rest } = payload.application;
    void _jd;
    const summary: ApplicationSummary = {
      ...rest,
      hasResume: resumeTex.length > 0,
      hasCoverLetter: coverLetterTex.length > 0,
    };
    setApplications((current) => current.map((item) => (item.id === id ? summary : item)));
  }

  async function onDelete(id: string) {
    const response = await fetch(`/api/applications/${id}`, { method: "DELETE" });
    if (!response.ok && response.status !== 204) {
      setError("Could not delete that row.");
      return;
    }
    setApplications((current) => current.filter((application) => application.id !== id));
    if (openId === id) setOpenId(null);
  }

  return (
    <main className="shell">
      <header className="masthead">
        <p className="kicker">Sreeniketh Aathreya · application atelier</p>
        <h1>Tracker</h1>
        <p className="lede">
          Every time the cloud agent writes a resume, the company, posting, generation time,
          and LaTeX source land here.
        </p>
        <Nav />
      </header>

      <section className="composer">
        <div className="tracker-toolbar">
          <label className="field" style={{ marginTop: 0, flex: 1 }}>
            <span>Search</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Company, role, or keyword"
            />
          </label>
          <p className="hint tracker-count">
            {filtered.length} of {applications.length} generated
          </p>
        </div>
      </section>

      {error ? <p className="error">{error}</p> : null}

      <section className="results tracker-list">
        {loading ? <p className="hint">Loading tracker…</p> : null}
        {!loading && filtered.length === 0 ? (
          <p className="hint">
            No rows yet. Generate a resume on the Generate screen and it will appear here.
          </p>
        ) : null}

        {filtered.map((application) => {
          const open = openId === application.id;
          const received = application.responseReceived === true;
          return (
            <article key={application.id} className="tracker-row">
              <header className="tracker-row-head">
                <label className="response-check">
                  <input
                    type="checkbox"
                    checked={received}
                    onChange={(event) =>
                      void patchApplication(application.id, {
                        responseReceived: event.target.checked,
                      })
                    }
                  />
                  <span>Response</span>
                </label>
                <button
                  type="button"
                  className="tracker-toggle"
                  onClick={() => setOpenId(open ? null : application.id)}
                >
                  <strong>{application.company}</strong>
                  <span>{application.role || "Role not set"}</span>
                  <time dateTime={application.generatedAt}>{formatDate(application.generatedAt)}</time>
                </button>
                <button type="button" className="ghost" onClick={() => void onDelete(application.id)}>
                  Remove
                </button>
              </header>

              {open ? <ApplicationDetail summary={application} onPatch={patchApplication} /> : null}
            </article>
          );
        })}
      </section>
    </main>
  );
}
