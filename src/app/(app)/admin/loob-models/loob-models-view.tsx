"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { AdminCatalogView } from "@/lib/billing/loob-catalog";

function Price({ inputPerMillion, outputPerMillion }: { inputPerMillion: number; outputPerMillion: number }) {
  return (
    <span className="text-sm tabular-nums">
      ${inputPerMillion.toFixed(2)} in / ${outputPerMillion.toFixed(2)} out
      <span className="text-muted-foreground"> per 1M tok</span>
    </span>
  );
}

export function LoobModelsView({ initial }: { initial: AdminCatalogView }) {
  const [view, setView] = useState<AdminCatalogView>(initial);
  const [reloading, setReloading] = useState(false);

  async function reload() {
    setReloading(true);
    try {
      const res = await fetch("/api/admin/loob-models/reload", { method: "POST" });
      if (res.ok) setView((await res.json()) as AdminCatalogView);
    } finally {
      setReloading(false);
    }
  }

  const credByName = new Map(view.credentials.map((c) => [c.name, c]));

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="text-sm">
          {!view.present ? (
            <span className="text-muted-foreground">
              No <code>data/loob-models.yaml</code> found — managed inference is off.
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
        <Button variant="outline" size="sm" onClick={reload} disabled={reloading}>
          {reloading ? "Reloading…" : "Reload config"}
        </Button>
      </div>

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
            {view.catalog.map((m) => (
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
                  </div>
                  <Price inputPerMillion={m.inputPerMillion} outputPerMillion={m.outputPerMillion} />
                </div>
                {m.description && <p className="mt-1 text-sm text-muted-foreground">{m.description}</p>}
                <ol className="mt-3 space-y-1 text-sm">
                  {m.backends.map((b, i) => (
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
                    </li>
                  ))}
                </ol>
              </div>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
