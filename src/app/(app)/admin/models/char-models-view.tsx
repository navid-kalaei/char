"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import type { AdminCatalogView } from "@/lib/billing/char-catalog";
import type { HealthReport, ModelHealth } from "@/lib/billing/char-health";
import { apiSend } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import {
  AdminCatalogViewSchema,
  AdminModelsEditResponseSchema,
  CharHealthResponseSchema,
} from "@/lib/validators";
import { ModelCard, type BackendPanel, type ModelPanel } from "./char-models-card";
import { AddModelForm, CredentialForm, type EditFn } from "./char-models-editor";
import { ADMIN_MODELS_API, ADMIN_MODELS_HEALTH_API, ADMIN_MODELS_RELOAD_API } from "@/lib/api-urls";

/**
 * The open credential-scoped panel — ONE slot, like ModelPanel: opening the
 * delete confirm closes the edit form and vice versa. `{ mode: "add" }` is the
 * add form (it has no name yet); it replaced a `""`-name sentinel.
 */
type CredPanel = { name: string; mode: "edit" | "confirmDelete" } | { mode: "add" };

function relativeTime(iso: string): string {
  const secs = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

export function CharModelsView({
  initial,
  backendLimits,
}: {
  initial: AdminCatalogView;
  /** Per-model min real backend context length (§11.18), for the advisory window
   *  warning. Computed once on the server at page load — a backend-model-id edit in
   *  this session won't refresh it (a page reload does); it's advisory, and
   *  `npm run check:catalog` is the enforcement. */
  backendLimits: Record<string, number>;
}) {
  const [view, setView] = useState<AdminCatalogView>(initial);
  // Three independent single-slot panels. A model's field form and one of its
  // backend forms edit different fields with different save actions, so
  // backendPanel stays SEPARATE from modelPanel and the two can coexist.
  const [modelPanel, setModelPanel] = useState<ModelPanel | null>(null);
  const [backendPanel, setBackendPanel] = useState<BackendPanel | null>(null);
  const [credPanel, setCredPanel] = useState<CredPanel | null>(null);

  // Show the last persisted report (from the poller or a prior button press) on
  // load — no probing, so it's instant. SWR reads it once and caches it; the
  // health-check button below refreshes the cache in place via mutateHealth.
  const { data: healthData, mutate: mutateHealth } = useApiQuery(
    ADMIN_MODELS_HEALTH_API,
    CharHealthResponseSchema,
    { revalidateOnFocus: false },
  );
  const health: HealthReport | null = healthData?.report ?? null;

  const reload = useAsyncAction(async () => {
    setView(await apiSend("POST", ADMIN_MODELS_RELOAD_API, undefined, AdminCatalogViewSchema));
  });

  const runHealthCheck = useAsyncAction(async () => {
    const d = await apiSend("POST", ADMIN_MODELS_HEALTH_API, undefined, CharHealthResponseSchema);
    // Push the fresh report into the SWR cache (no refetch).
    await mutateHealth({ report: d.report }, { revalidate: false });
  });

  // The catalog edit primitive: post an action, and on the server's fresh view
  // re-render live. A 400 throws the server's validation message (ApiError) so a
  // form can show it inline and stay open (the "live check"). Quick summary-row
  // actions use the `edit` useAsyncAction wrapper; the field/backend forms call
  // submitEdit directly (they need close-on-success + local error).
  const submitEdit: EditFn = async (action) => {
    const d = await apiSend(
      // PATCH: the action MODIFIES the catalog (§10 A5 — the verb left the path).
      "PATCH",
      ADMIN_MODELS_API,
      action,
      AdminModelsEditResponseSchema,
    );
    setView(d.view);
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
            <span className="text-success">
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
                {view.credentials.map((c) => {
                  // This row's slice of the single credential panel, if it's ours.
                  const panel =
                    credPanel && credPanel.mode !== "add" && credPanel.name === c.name ? credPanel : null;
                  return (
                    <li key={c.name}>
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{c.name}</code>
                        <span className="text-muted-foreground">→ {c.provider}</span>
                        <span className={c.hasKey ? "text-success" : "text-red-600 dark:text-red-500"}>
                          {c.hasKey ? "key set" : "NO KEY"}
                        </span>
                        {c.hasReverseProxy && <span className="text-muted-foreground">· proxy</span>}
                        {c.hasProxyPassword && <span className="text-muted-foreground">· proxy pw</span>}
                        <span className="ml-auto flex items-center gap-0.5">
                          <Button
                            size="sm"
                            variant={panel?.mode === "edit" ? "secondary" : "ghost"}
                            disabled={edit.busy}
                            onClick={() =>
                              setCredPanel(panel?.mode === "edit" ? null : { name: c.name, mode: "edit" })
                            }
                          >
                            {panel?.mode === "edit" ? "Close" : "Edit"}
                          </Button>
                          {panel?.mode === "confirmDelete" ? (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                className="border-red-500 text-red-600 dark:text-red-500"
                                disabled={edit.busy}
                                onClick={async () => {
                                  await edit.run({ action: "deleteCredential", name: c.name });
                                  setCredPanel(null);
                                }}
                              >
                                Remove
                              </Button>
                              <Button size="sm" variant="ghost" disabled={edit.busy} onClick={() => setCredPanel(null)}>
                                Cancel
                              </Button>
                            </>
                          ) : (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-red-600 dark:text-red-500"
                              disabled={edit.busy}
                              onClick={() => setCredPanel({ name: c.name, mode: "confirmDelete" })}
                            >
                              Remove
                            </Button>
                          )}
                        </span>
                      </div>
                      {panel?.mode === "edit" && (
                        <CredentialForm initial={c} edit={submitEdit} onDone={() => setCredPanel(null)} />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {credPanel?.mode === "add" ? (
              <CredentialForm edit={submitEdit} onDone={() => setCredPanel(null)} />
            ) : (
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => setCredPanel({ mode: "add" })}
                disabled={edit.busy}
              >
                + Add credential
              </Button>
            )}
            <p className="mt-2 text-xs text-muted-foreground">
              API keys and proxy passwords are write-only — they’re encrypted at rest and never shown again. Leave a key blank when editing to keep the current one.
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
              chat’s turn model — which is usually pricier.
            </p>
            <label className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">Extraction model</span>
              <Select
                className="h-8 w-auto text-sm"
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
              </Select>
            </label>
          </section>

          {/* Rolling summary (catalog root, audit S1): the dedicated model that
              compresses a chat's transcript. Ships as "None" — the summary runs
              on the chat's own (pricier) turn model — and escalates back to that
              turn model when a cheaper pinned model refuses. */}
          <section className="rounded-lg border p-4">
            <h2 className="mb-1 text-sm font-semibold">Rolling summary</h2>
            <p className="mb-3 text-xs text-muted-foreground">
              The dedicated model that compresses each chat’s transcript into its running
              summary. <em>None</em> reuses each chat’s turn model (the default, and usually
              pricier). A pinned model that refuses escalates back to the turn model
              automatically.
            </p>
            <label className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">Summary model</span>
              <Select
                className="h-8 w-auto text-sm"
                value={view.summaryModelId ?? ""}
                disabled={edit.busy}
                onChange={(e) => edit.run({ action: "setSummary", modelId: e.target.value || null })}
              >
                <option value="">None (reuse the turn model)</option>
                {view.catalog
                  .filter((m) => m.enabled)
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.id}){m.showToUsers ? "" : " · hidden"}
                    </option>
                  ))}
              </Select>
            </label>
          </section>

          {/* Branded models + their ordered backends. */}
          <section className="space-y-4">
            {view.catalog.map((m, mi) => (
              <ModelCard
                key={m.id}
                model={m}
                pricing={view.billingMode}
                isFirst={mi === 0}
                isLast={mi === view.catalog.length - 1}
                isDefault={view.defaultModelId === m.id}
                backendLimit={backendLimits[m.id]}
                health={healthByModel.get(m.id)}
                credByName={credByName}
                credentials={view.credentials}
                panel={modelPanel && modelPanel.modelId === m.id ? modelPanel : null}
                backendPanel={backendPanel && backendPanel.modelId === m.id ? backendPanel : null}
                edit={edit}
                submitEdit={submitEdit}
                onOpenPanel={setModelPanel}
                onOpenBackend={setBackendPanel}
              />
            ))}

            <AddModelForm credentials={view.credentials} edit={submitEdit} />
          </section>
        </>
      )}
    </div>
  );
}
