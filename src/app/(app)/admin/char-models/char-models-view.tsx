"use client";

import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import type { AdminCatalogView } from "@/lib/billing/char-catalog";
import type { HealthReport, ModelHealth } from "@/lib/billing/char-health";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { CharHealthResponseSchema } from "@/lib/validators";

function Price({ inputPerMillion, outputPerMillion }: { inputPerMillion: number; outputPerMillion: number }) {
  return (
    <span className="text-sm tabular-nums">
      ${inputPerMillion.toFixed(2)} in / ${outputPerMillion.toFixed(2)} out
      <span className="text-muted-foreground"> per 1M tok</span>
    </span>
  );
}

function relativeTime(iso: string): string {
  const secs = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

export function CharModelsView({ initial }: { initial: AdminCatalogView }) {
  const [view, setView] = useState<AdminCatalogView>(initial);
  const [reloading, setReloading] = useState(false);
  const [checking, setChecking] = useState(false);

  // Show the last persisted report (from the poller or a prior button press) on
  // load — no probing, so it's instant. SWR reads it once and caches it; the
  // health-check button below refreshes the cache in place via mutateHealth.
  const { data: healthData, mutate: mutateHealth } = useApiQuery(
    "/api/admin/char-models/health",
    CharHealthResponseSchema,
    { revalidateOnFocus: false },
  );
  const health: HealthReport | null = healthData?.report ?? null;

  async function reload() {
    setReloading(true);
    try {
      const res = await fetch("/api/admin/char-models/reload", { method: "POST" });
      if (res.ok) setView((await res.json()) as AdminCatalogView);
    } finally {
      setReloading(false);
    }
  }

  const runHealthCheck = useCallback(async () => {
    setChecking(true);
    try {
      const res = await fetch("/api/admin/char-models/health", { method: "POST" });
      if (res.ok) {
        const d = (await res.json()) as { report: HealthReport };
        // Push the fresh report into the SWR cache (no refetch).
        await mutateHealth({ report: d.report }, { revalidate: false });
      }
    } finally {
      setChecking(false);
    }
  }, [mutateHealth]);

  const [busy, setBusy] = useState(false);
  const [editErr, setEditErr] = useState<string | null>(null);

  // Apply a structural edit (default/enable/reorder); the server rewrites the
  // YAML, hot-reloads, and returns the fresh view so the list re-renders live.
  const edit = useCallback(async (action: Record<string, unknown>) => {
    setBusy(true);
    setEditErr(null);
    try {
      const res = await fetch("/api/admin/char-models/edit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(action),
      });
      const d = (await res.json().catch(() => ({}))) as { view?: AdminCatalogView; error?: string };
      if (res.ok && d.view) setView(d.view);
      else setEditErr(d.error ?? "Edit failed");
    } finally {
      setBusy(false);
    }
  }, []);

  const credByName = new Map(view.credentials.map((c) => [c.name, c]));
  const healthByModel = new Map<string, ModelHealth>(
    (health?.models ?? []).map((m) => [m.id, m])
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="text-sm">
          {!view.present ? (
            <span className="text-muted-foreground">
              No <code>data/char-models.yaml</code> found — managed inference is off.
            </span>
          ) : view.ok ? (
            <span className="text-green-600 dark:text-green-500">
              ✓ Config loaded — {view.catalog.length} model{view.catalog.length === 1 ? "" : "s"},{" "}
              {view.credentials.length} credential{view.credentials.length === 1 ? "" : "s"}.
            </span>
          ) : (
            <span className="text-red-600 dark:text-red-500">✗ Config invalid: {view.error}</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {view.ok && (
            <Button variant="outline" size="sm" onClick={runHealthCheck} disabled={checking}>
              {checking ? "Checking…" : "Health check"}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={reload} disabled={reloading}>
            {reloading ? "Reloading…" : "Reload config"}
          </Button>
        </div>
      </div>

      {view.ok && health && (
        <div className="text-xs text-muted-foreground">
          Health last checked {relativeTime(health.checkedAt)} ({health.durationMs} ms).{" "}
          {health.models.filter((m) => m.available).length}/{health.models.length} models available.
        </div>
      )}

      {editErr && <div className="text-sm text-red-600 dark:text-red-500">✗ {editErr}</div>}

      {view.ok && (
        <>
          {/* Credentials (names + providers; keys never leave the server). */}
          <section className="rounded-lg border p-4">
            <h2 className="mb-3 text-sm font-semibold">Credentials</h2>
            {view.credentials.length === 0 ? (
              <p className="text-sm text-muted-foreground">None defined.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {view.credentials.map((c) => (
                  <li key={c.name} className="flex items-center gap-2">
                    <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{c.name}</code>
                    <span className="text-muted-foreground">→ {c.provider}</span>
                    <span className={c.hasKey ? "text-green-600 dark:text-green-500" : "text-red-600 dark:text-red-500"}>
                      {c.hasKey ? "key set" : "NO KEY"}
                    </span>
                    {c.hasReverseProxy && <span className="text-muted-foreground">· proxy</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Branded models + their ordered backends. */}
          <section className="space-y-4">
            {view.catalog.map((m, mi) => (
              <div key={m.id} className="rounded-lg border p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="font-semibold">{m.name}</h3>
                    <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{m.id}</code>
                    {!m.enabled && <span className="text-xs text-red-600 dark:text-red-500">disabled</span>}
                    {m.enabled && !m.showToUsers && (
                      <span className="text-xs text-muted-foreground">hidden from users</span>
                    )}
                    {view.defaultModelId === m.id && (
                      <span className="text-xs text-primary">default</span>
                    )}
                    {healthByModel.has(m.id) &&
                      (healthByModel.get(m.id)!.available ? (
                        <span className="text-xs text-green-600 dark:text-green-500">● available</span>
                      ) : (
                        <span className="text-xs text-red-600 dark:text-red-500">● unavailable</span>
                      ))}
                  </div>
                  <Price inputPerMillion={m.inputPerMillion} outputPerMillion={m.outputPerMillion} />
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy || mi === 0}
                    onClick={() => edit({ action: "moveModel", modelId: m.id, dir: "up" })}
                    title="Move up"
                  >
                    ↑
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy || mi === view.catalog.length - 1}
                    onClick={() => edit({ action: "moveModel", modelId: m.id, dir: "down" })}
                    title="Move down"
                  >
                    ↓
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => edit({ action: "setEnabled", modelId: m.id, enabled: !m.enabled })}
                  >
                    {m.enabled ? "Disable" : "Enable"}
                  </Button>
                  {m.enabled && view.defaultModelId !== m.id && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => edit({ action: "setDefault", modelId: m.id })}
                    >
                      Set default
                    </Button>
                  )}
                </div>
                {m.description && <p className="mt-1 text-sm text-muted-foreground">{m.description}</p>}
                <ol className="mt-3 space-y-1 text-sm">
                  {m.backends.map((b, i) => {
                    const bh = healthByModel
                      .get(m.id)
                      ?.backends.find((x) => x.priority === b.priority && x.credential === b.credential);
                    return (
                      <li key={i} className="flex items-center gap-2">
                        <span className="text-muted-foreground tabular-nums">#{b.priority}</span>
                        <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{b.model}</code>
                        <span className="text-muted-foreground">via</span>
                        <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{b.credential}</code>
                        {!b.credentialResolved ? (
                          <span className="text-red-600 dark:text-red-500">unknown credential!</span>
                        ) : (
                          <span className="text-muted-foreground">({credByName.get(b.credential)?.provider})</span>
                        )}
                        {bh &&
                          (bh.ok ? (
                            <span className="text-green-600 dark:text-green-500">✓ {bh.latencyMs}ms</span>
                          ) : (
                            <span className="text-red-600 dark:text-red-500">
                              ✗ {bh.status ?? "—"} {bh.code ?? bh.error ?? "failed"}
                            </span>
                          ))}
                        {m.backends.length > 1 && (
                          <span className="ml-auto flex items-center gap-0.5">
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy || i === 0}
                              onClick={() => edit({ action: "moveBackend", modelId: m.id, index: i, dir: "up" })}
                              title="Try earlier"
                            >
                              ↑
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={busy || i === m.backends.length - 1}
                              onClick={() => edit({ action: "moveBackend", modelId: m.id, index: i, dir: "down" })}
                              title="Try later"
                            >
                              ↓
                            </Button>
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </div>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
