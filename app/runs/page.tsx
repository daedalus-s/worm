"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Nav } from "../components/Nav";
import type { RunSummary } from "@/lib/contracts";
import { formatDate } from "@/lib/client-utils";

function duration(run: RunSummary): string {
  if (!run.startedAt) return "—";
  const end = run.finishedAt ? new Date(run.finishedAt) : new Date();
  const seconds = Math.max(0, Math.round((end.getTime() - new Date(run.startedAt).getTime()) / 1000));
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
}

export default function RunsPage() {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/runs");
      if (!response.ok) throw new Error("Could not load runs.");
      const payload = (await response.json()) as { runs: RunSummary[] };
      setRuns(payload.runs);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load runs.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [load]);

  async function action(id: string, kind: "cancel" | "retry") {
    const response = await fetch(`/api/runs/${id}/${kind}`, { method: "POST" });
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      setError(payload?.error ?? `Could not ${kind} that run.`);
      return;
    }
    await load();
  }

  return (
    <main className="shell">
      <header className="masthead">
        <p className="kicker">Sreeniketh Aathreya · application atelier</p>
        <h1>Runs</h1>
        <p className="lede">
          Every generation runs in the background and is saved here, so a refresh never loses it.
        </p>
        <Nav />
      </header>

      {error ? <p className="error">{error}</p> : null}
      {loading ? <p className="hint">Loading runs…</p> : null}

      <section className="results tracker-list">
        {!loading && runs.length === 0 ? <p className="hint">No runs yet.</p> : null}
        {runs.map((run) => {
          const active = run.status === "queued" || run.status === "running";
          return (
            <article key={run.id} className="tracker-row">
              <header className="tracker-row-head">
                <strong>{run.status}</strong>
                <span className="tracker-toggle">
                  <strong>{run.company}</strong>
                  <span>{run.role || "Role not set"}</span>
                  <time dateTime={run.createdAt}>{formatDate(run.createdAt)}</time>
                </span>
                <span className="hint">
                  {run.modelLabel ?? "model pending"} · {duration(run)}
                </span>
                <Link href={`/?run=${run.id}`}>Open</Link>
                {active ? (
                  <button type="button" className="ghost" onClick={() => void action(run.id, "cancel")}>
                    Cancel
                  </button>
                ) : (
                  <button type="button" className="ghost" onClick={() => void action(run.id, "retry")}>
                    Retry
                  </button>
                )}
              </header>
              {run.error ? <p className="error">{run.error}</p> : null}
            </article>
          );
        })}
      </section>
    </main>
  );
}
