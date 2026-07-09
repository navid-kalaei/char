"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { AdminCatalogView } from "@/lib/billing/char-catalog";
import type { HealthReport, ModelHealth } from "@/lib/billing/char-health";
import { apiSend } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { CharHealthResponseSchema } from "@/lib/validators";
import { ModelFieldsForm, BackendsEditor, BackendForm, AddModelForm, CredentialForm, type EditFn } from "./char-models-editor";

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
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingBackend, setEditingBackend] = useState<string | null>(null); // `${modelId}:${index}`
  const [editingCred, setEditingCred] = useState<string | null>(null); // credential name, or "" = add
  const [confirmDeleteCred, setConfirmDeleteCred] = useState<string | null>(null);

  // Show the last persisted report (from the poller or a prior button press) on
  // load — no probing, so it's instant. SWR reads it once and caches it; the
  // health-check button below refreshes the cache in place via mutateHealth.
  const { data: healthData, mutate: mutateHealth } = useApiQuery(
    "/api/admin/char-models/health",
    CharHealthResponseSchema,
    { revalidateOnFocus: false },
  );
  const health: HealthReport | null = healthData?.report ?? null;

  const reload = useAsyncAction(async () => {
    setView(await apiSend<AdminCatalogView>("POST", "/api/admin/char-models/reload"));
  });

  const runHealthCheck = useAsyncAction(async () => {
    const d = await apiSend<{ report: HealthReport }>("POST", "/api/admin/char-models/health");
    // Push the fresh report into the SWR cache (no refetch).
    await mutateHealth({ report: d.report }, { revalidate: false });
  });

  // The catalog edit primitive: post an action, and on the server's fresh view
  // re-render live. THROWS the server's validation message on a 400 so a form can
  // show it inline and stay open (the "live check"). Quick summary-row actions use
  // the `edit` useAsyncAction wrapper; the field/backend forms call submitEdit
  // directly (they need close-on-success + local error).
  const submitEdit: EditFn = async (action) => {
    const d = await apiSend<{ view?: AdminCatalogView; error?: string }>(
      "POST",
      "/api/admin/char-models/edit",
      action,
    );
    if (d.view) setView(d.view);
    else throw new Error(d.error ?? "Edit failed");
  };
  const edit = useAsyncAction(submitEdit);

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
              No managed catalog yet — seed one from <code>data/char-models.yaml</code> (<code>npm run catalog:seed</code>).
            </span>
          ) : view.ok ? (
            <span className="text-green-600 dark:text-green-500">
              ✓ Catalog loaded — {view.catalog.length} model{view.catalog.length === 1 ? "" : "s"},{" "}
              {view.credentials.length} credential{view.credentials.length === 1 ? "" : "s"}.
            </span>
          ) : (
            <span className="text-red-600 dark:text-red-500">✗ Config invalid: {view.error}</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {view.ok && (
            <Button variant="outline" size="sm" onClick={() => runHealthCheck.run()} disabled={runHealthCheck.busy}>
              {runHealthCheck.busy ? "Checking…" : "Health check"}
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => reload.run()} disabled={reload.busy}>
            {reload.busy ? "Reloading…" : "Reload from DB"}
          </Button>
        </div>
      </div>

      {view.ok && health && (
        <div className="text-xs text-muted-foreground">
          Health last checked {relativeTime(health.checkedAt)} ({health.durationMs} ms).{" "}
          {health.models.filter((m) => m.available).length}/{health.models.length} models available.
        </div>
      )}

      {edit.error && <div className="text-sm text-red-600 dark:text-red-500">✗ {edit.error}</div>}

      {view.ok && (
        <>
          {/* Credentials (names + providers; keys never leave the server — the
              key/password inputs are write-only and never pre-filled). */}
          <section className="rounded-lg border p-4">
            <h2 className="mb-3 text-sm font-semibold">Credentials</h2>
            {view.credentials.length === 0 ? (
              <p className="text-sm text-muted-foreground">None defined.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {view.credentials.map((c) => (
                  <li key={c.name}>
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{c.name}</code>
                      <span className="text-muted-foreground">→ {c.provider}</span>
                      <span className={c.hasKey ? "text-green-600 dark:text-green-500" : "text-red-600 dark:text-red-500"}>
                        {c.hasKey ? "key set" : "NO KEY"}
                      </span>
                      {c.hasReverseProxy && <span className="text-muted-foreground">· proxy</span>}
                      {c.hasProxyPassword && <span className="text-muted-foreground">· proxy pw</span>}
                      <span className="ml-auto flex items-center gap-0.5">
                        <Button
                          size="sm"
                          variant={editingCred === c.name ? "secondary" : "ghost"}
                          disabled={edit.busy}
                          onClick={() => setEditingCred(editingCred === c.name ? null : c.name)}
                        >
                          {editingCred === c.name ? "Close" : "Edit"}
                        </Button>
                        {confirmDeleteCred === c.name ? (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              className="border-red-500 text-red-600 dark:text-red-500"
                              disabled={edit.busy}
                              onClick={async () => {
                                await edit.run({ action: "deleteCredential", name: c.name });
                                setConfirmDeleteCred(null);
                              }}
                            >
                              Remove
                            </Button>
                            <Button size="sm" variant="ghost" disabled={edit.busy} onClick={() => setConfirmDeleteCred(null)}>
                              Cancel
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-red-600 dark:text-red-500"
                            disabled={edit.busy}
                            onClick={() => setConfirmDeleteCred(c.name)}
                          >
                            Remove
                          </Button>
                        )}
                      </span>
                    </div>
                    {editingCred === c.name && (
                      <CredentialForm initial={c} edit={submitEdit} onDone={() => setEditingCred(null)} />
                    )}
                  </li>
                ))}
              </ul>
            )}
            {editingCred === "" ? (
              <CredentialForm edit={submitEdit} onDone={() => setEditingCred(null)} />
            ) : (
              <Button variant="outline" size="sm" className="mt-3" onClick={() => setEditingCred("")} disabled={edit.busy}>
                + Add credential
              </Button>
            )}
            <p className="mt-2 text-xs text-muted-foreground">
              API keys and proxy passwords are write-only — they&apos;re encrypted at rest and never shown again. Leave a key blank when editing to keep the current one.
            </p>
          </section>

          {/* Memory extraction (catalog root): the dedicated cheap model that runs
              self-writing memory extraction. Usually a hidden (showToUsers:false)
              model. "None" reuses each turn's model (pricier). The server rejects
              disabling a model while it's selected here. */}
          <section className="rounded-lg border p-4">
            <h2 className="mb-1 text-sm font-semibold">Memory extraction</h2>
            <p className="mb-3 text-xs text-muted-foreground">
              The dedicated model that runs self-writing memory extraction. Choose an enabled
              catalog model (typically an internal, hidden one) or <em>None</em> to reuse each
              chat&apos;s turn model — which is usually pricier.
            </p>
            <label className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">Extraction model</span>
              <select
                className="rounded-md border bg-background px-2 py-1 text-sm"
                value={view.extractionModelId ?? ""}
                disabled={edit.busy}
                onChange={(e) => edit.run({ action: "setExtraction", modelId: e.target.value || null })}
              >
                <option value="">None (reuse the turn model)</option>
                {view.catalog
                  .filter((m) => m.enabled)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.id}){m.showToUsers ? "" : " · hidden"}
                    </option>
                  ))}
              </select>
            </label>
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
                    {m.reasoning && <span className="text-xs text-purple-600 dark:text-purple-400">reasoning</span>}
                    {m.structuredOutput && (
                      <span className="text-xs text-blue-600 dark:text-blue-400">structured output</span>
                    )}
                    {(() => {
                      const health = healthByModel.get(m.id);
                      if (!health) return null;
                      return health.available ? (
                        <span className="text-xs text-green-600 dark:text-green-500">● available</span>
                      ) : (
                        <span className="text-xs text-red-600 dark:text-red-500">● unavailable</span>
                      );
                    })()}
                  </div>
                  <Price inputPerMillion={m.inputPerMillion} outputPerMillion={m.outputPerMillion} />
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={edit.busy || mi === 0}
                    onClick={() => edit.run({ action: "moveModel", modelId: m.id, dir: "up" })}
                    title="Move up"
                  >
                    ↑
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={edit.busy || mi === view.catalog.length - 1}
                    onClick={() => edit.run({ action: "moveModel", modelId: m.id, dir: "down" })}
                    title="Move down"
                  >
                    ↓
                  </Button>
                  <Button
                    size="sm"
                    variant={editingId === m.id ? "secondary" : "ghost"}
                    disabled={edit.busy}
                    onClick={() => setEditingId(editingId === m.id ? null : m.id)}
                  >
                    {editingId === m.id ? "Close" : "Edit"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={edit.busy}
                    onClick={() => edit.run({ action: "setEnabled", modelId: m.id, enabled: !m.enabled })}
                  >
                    {m.enabled ? "Disable" : "Enable"}
                  </Button>
                  {m.enabled && view.defaultModelId !== m.id && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={edit.busy}
                      onClick={() => edit.run({ action: "setDefault", modelId: m.id })}
                    >
                      Set default
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={edit.busy}
                    onClick={() =>
                      edit.run({ action: "setStructured", modelId: m.id, structuredOutput: !m.structuredOutput })
                    }
                    title="Force provider structured output for memory extraction on this model"
                  >
                    {m.structuredOutput ? "Structured output: on" : "Structured output: off"}
                  </Button>
                  {confirmDeleteId === m.id ? (
                    <span className="ml-auto flex items-center gap-1">
                      <span className="text-xs text-muted-foreground">Delete {m.id}?</span>
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-red-500 text-red-600 dark:text-red-500"
                        disabled={edit.busy}
                        onClick={async () => {
                          await edit.run({ action: "deleteModel", modelId: m.id });
                          setConfirmDeleteId(null);
                        }}
                      >
                        Delete
                      </Button>
                      <Button size="sm" variant="ghost" disabled={edit.busy} onClick={() => setConfirmDeleteId(null)}>
                        Cancel
                      </Button>
                    </span>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="ml-auto text-red-600 dark:text-red-500"
                      disabled={edit.busy}
                      onClick={() => setConfirmDeleteId(m.id)}
                    >
                      Delete
                    </Button>
                  )}
                </div>

                {editingId === m.id && (
                  <ModelFieldsForm model={m} edit={submitEdit} onDone={() => setEditingId(null)} />
                )}

                {/* structuredOutput routes memory extraction through the strict-JSON
                    generateObject path; a backend that can't do it hard-errors every
                    turn. The flag isn't verified on save — link the admin to the
                    pre-deploy capability guard. */}
                {m.structuredOutput && (
                  <p className="mt-2 text-xs text-amber-600 dark:text-amber-500">
                    ⚠ Structured output forces the strict-JSON extraction path. Verify the backend
                    actually supports it with <code className="rounded bg-muted px-1 py-0.5">npm run check:catalog</code>{" "}
                    (also runs pre-deploy) — a mis-flagged model silently stops writing memory.
                  </p>
                )}
                {m.description && <p className="mt-1 text-sm text-muted-foreground">{m.description}</p>}
                <ol className="mt-3 space-y-1 text-sm">
                  {m.backends.map((b, i) => {
                    const bh = healthByModel
                      .get(m.id)
                      ?.backends.find((x) => x.priority === b.priority && x.credential === b.credential);
                    const bkey = `${m.id}:${i}`;
                    if (editingBackend === bkey) {
                      return (
                        <li key={i}>
                          <BackendForm
                            model={m}
                            credentials={view.credentials}
                            index={i}
                            initial={b}
                            edit={submitEdit}
                            onDone={() => setEditingBackend(null)}
                          />
                        </li>
                      );
                    }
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
                        {b.cost && (
                          <span className="text-xs text-muted-foreground">
                            COGS ${b.cost.inputPerMillion}/{b.cost.outputPerMillion}
                          </span>
                        )}
                        {bh &&
                          (bh.ok ? (
                            <span className="text-green-600 dark:text-green-500">✓ {bh.latencyMs}ms</span>
                          ) : (
                            <span className="text-red-600 dark:text-red-500">
                              ✗ {bh.status ?? "—"} {bh.code ?? bh.error ?? "failed"}
                            </span>
                          ))}
                        <span className="ml-auto flex items-center gap-0.5">
                          {m.backends.length > 1 && (
                            <>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={edit.busy || i === 0}
                                onClick={() => edit.run({ action: "moveBackend", modelId: m.id, index: i, dir: "up" })}
                                title="Try earlier"
                              >
                                ↑
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={edit.busy || i === m.backends.length - 1}
                                onClick={() => edit.run({ action: "moveBackend", modelId: m.id, index: i, dir: "down" })}
                                title="Try later"
                              >
                                ↓
                              </Button>
                            </>
                          )}
                          <Button size="sm" variant="ghost" disabled={edit.busy} onClick={() => setEditingBackend(bkey)}>
                            Edit
                          </Button>
                          {m.backends.length > 1 && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-red-600 dark:text-red-500"
                              disabled={edit.busy}
                              onClick={() => edit.run({ action: "deleteBackend", modelId: m.id, index: i })}
                              title="Remove backend"
                            >
                              ✕
                            </Button>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ol>
                <BackendsEditor model={m} credentials={view.credentials} edit={submitEdit} />
              </div>
            ))}

            <AddModelForm credentials={view.credentials} edit={submitEdit} />
          </section>
        </>
      )}
    </div>
  );
}
