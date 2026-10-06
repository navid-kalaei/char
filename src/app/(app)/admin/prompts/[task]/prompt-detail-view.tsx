"use client";

// The /admin/prompts task detail (iteration 4). Information hierarchy, top → bottom
// (prompt-store.md §5): active template + change note → editor (save a new draft,
// then a separate activate) → version history with diff + per-version stats →
// recent runs LAST (raw user content, revealed explicitly + logged, R15).
//
// Append-only by construction: "Save as new version" POSTs `saveVersion` (a fresh
// row); "Activate"/"Roll back" POSTs `activate` (a flag flip + audit row). The
// server re-validates everything and the view re-renders from its fresh response.

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { apiGet, apiSend } from "@/lib/api-client";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { formatRelativeTime } from "@/lib/relative-time";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { lineDiff } from "@/lib/prompts/line-diff";
import { TASK_CHAIN_BUDGET_MS } from "@/lib/prompts/task-timing";
import { adminPromptApi, adminPromptRunsApi } from "@/lib/api-urls";
import { PromptDetailResponseSchema } from "@/lib/validators";
import { PlaygroundPanel } from "./playground-panel";
import type { LlmTask } from "@/lib/prompts/tasks";
import type {
  PromptDetailView as DetailView,
  PromptVersion,
  PromptRun,
  ModelChoice,
} from "@/lib/prompts/admin-prompts";

// Client mirror of the server MAX_FALLBACK_CHAIN cap (that constant lives in a
// server-only module). The server rejects an over-long chain regardless — this is
// just UX; keep the two equal.
const MAX_FALLBACKS = 3;

function formatCost(micro: number | null): string {
  if (micro == null) return "—";
  return `$${(micro / MICRO_PER_USD).toFixed(4)}`;
}
function formatPct(rate: number | null): string {
  return rate == null ? "—" : `${Math.round(rate * 100)}%`;
}

export function PromptDetailView({ initial, models }: { initial: DetailView; models: ModelChoice[] }) {
  const [view, setView] = useState<DetailView>(initial);
  const active = view.versions.find((v) => v.active) ?? null;

  const [editing, setEditing] = useState(false);
  // Activation confirm target (rollback = activating an older-than-active version).
  const [confirm, setConfirm] = useState<{ version: PromptVersion; rollback: boolean } | null>(null);

  const save = useAsyncAction(async (payload: Record<string, unknown>) => {
    const d = await apiSend(
      "PATCH",
      adminPromptApi(view.task),
      { action: "saveVersion", ...payload },
      PromptDetailResponseSchema,
    );
    setView(d.view);
    setEditing(false);
  });

  const activate = useAsyncAction(async (promptId: string) => {
    const d = await apiSend(
      "PATCH",
      adminPromptApi(view.task),
      { action: "activate", promptId },
      PromptDetailResponseSchema,
    );
    setView(d.view);
    setConfirm(null);
  });

  return (
    <div className="space-y-8">
      {/* ── 1. Active version — the production prompt ─────────────────────── */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Active version</h2>
          {!editing && (
            <Button size="sm" onClick={() => setEditing(true)}>
              Edit → new version
            </Button>
          )}
        </div>
        {active ? (
          <div className="space-y-2 rounded-lg border p-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <StatusBadge variant="active" size="sm" dot>
                v{active.version}
              </StatusBadge>
              <span className="text-muted-foreground">
                {active.model}
                {active.fallbackModels.length > 0 && ` → ${active.fallbackModels.join(" → ")}`}
              </span>
              <span suppressHydrationWarning className="ml-auto text-xs text-muted-foreground">
                edited {formatRelativeTime(new Date(active.createdAt).getTime())}
                {active.createdBy ? ` · by ${active.createdBy}` : " · seed"}
              </span>
            </div>
            {active.notes && (
              <p className="text-sm">
                <span className="text-muted-foreground">Change note: </span>
                {active.notes}
              </p>
            )}
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-muted/40 p-3 text-xs">
              {active.template}
            </pre>
          </div>
        ) : (
          <p className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
            No active version — the task will fail loud until one is activated below.
          </p>
        )}
      </section>

      {/* ── Editor — save a new draft version, then activate separately ────── */}
      {editing && (
        <PromptEditor
          task={view.task}
          base={active}
          models={models}
          variables={view.variables}
          busy={save.busy}
          error={save.error}
          onSave={(p) => save.run(p)}
          onCancel={() => {
            save.reset();
            setEditing(false);
          }}
        />
      )}

      {/* ── 2. Version history + diff + per-version stats ──────────────────── */}
      <VersionHistory
        versions={view.versions}
        busy={activate.busy}
        error={activate.error}
        onActivate={(version) =>
          setConfirm({ version, rollback: active != null && version.version < active.version })
        }
      />

      <VersionDiff versions={view.versions} />

      {/* ── R16 audit trail — who activated/rolled back / viewed runs, when ── */}
      <AuditTrail audit={view.audit} />

      {/* ── 3. Recent runs LAST — raw user content, revealed + logged ──────── */}
      <RecentRuns task={view.task} />

      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.rollback ? "Roll back to this version?" : "Activate this version?"}
        description={
          confirm
            ? `Version ${confirm.version.version} will become the live prompt for "${view.task}" on every replica within seconds. This is recorded in the audit trail.`
            : ""
        }
        confirmLabel={confirm?.rollback ? "Roll back" : "Activate"}
        destructive={confirm?.rollback ?? false}
        busy={activate.busy}
        onConfirm={() => confirm && activate.run(confirm.version.id)}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}

/** Draft editor — controlled inputs; on save the parent POSTs `saveVersion`. */
function PromptEditor({
  task,
  base,
  models,
  variables,
  busy,
  error,
  onSave,
  onCancel,
}: {
  task: LlmTask;
  base: PromptVersion | null;
  models: ModelChoice[];
  variables: { key: string; optional: boolean }[];
  busy: boolean;
  error: string | null;
  onSave: (payload: Record<string, unknown>) => void;
  onCancel: () => void;
}) {
  const [template, setTemplate] = useState(base?.template ?? "");
  const [model, setModel] = useState(base?.model ?? models[0]?.id ?? "");
  const [fallbacks, setFallbacks] = useState<string[]>(base?.fallbackModels ?? []);
  const [notes, setNotes] = useState("");

  // Options include the current model even if it's no longer an enabled catalog
  // entry, so editing a version pinned to a since-hidden model doesn't lose it.
  const modelOptions = useMemo(() => {
    const opts = [...models];
    // A model that's gone from the catalog has no attributes to read — assume
    // not-reasoning rather than warn about a model we can no longer describe.
    if (model && !opts.some((m) => m.id === model))
      opts.unshift({ id: model, name: `${model} (not in catalog)`, reasoning: false });
    return opts;
  }, [models, model]);

  // Reasoning models THINK before answering, so the same short artifact can take
  // minutes. The pin is what decides whether a wand feels instant or dies at its
  // budget, and nothing on this page used to say which kind you were picking.
  const reasoningPicks = useMemo(
    () => [model, ...fallbacks].filter((id) => models.find((m) => m.id === id)?.reasoning),
    [models, model, fallbacks],
  );

  const setFallbackAt = (i: number, value: string) =>
    setFallbacks((f) => f.map((v, j) => (j === i ? value : v)));
  const removeFallbackAt = (i: number) => setFallbacks((f) => f.filter((_, j) => j !== i));
  const addFallback = () => setFallbacks((f) => [...f, models.find((m) => m.id !== model)?.id ?? ""]);

  return (
    <section className="space-y-3 rounded-lg border bg-muted/20 p-4">
      <h2 className="text-sm font-semibold">New version</h2>

      <div className="space-y-1">
        <Label className="text-xs text-muted-foreground">Template</Label>
        <Textarea
          rows={12}
          className="font-mono sm:text-xs"
          value={template}
          onChange={(e) => setTemplate(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          Declared variables (use as <code>{"{{name}}"}</code>):{" "}
          {variables.length === 0 ? (
            <span>(none)</span>
          ) : (
            variables.map((v) => (
              <code key={v.key} className="mr-1 rounded bg-muted px-1 py-0.5">
                {`{{${v.key}}}`}
                {v.optional ? "?" : ""}
              </code>
            ))
          )}
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Model</Label>
          <Select value={model} onChange={(e) => setModel(e.target.value)}>
            {modelOptions.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.id})
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Fallback models (tried in order)</Label>
          {fallbacks.map((f, i) => (
            <div key={i} className="flex items-center gap-2">
              <Select className="flex-1" value={f} onChange={(e) => setFallbackAt(i, e.target.value)}>
                {modelOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.id})
                  </option>
                ))}
              </Select>
              <Button size="sm" variant="ghost" onClick={() => removeFallbackAt(i)}>
                ✕
              </Button>
            </div>
          ))}
          {fallbacks.length < MAX_FALLBACKS && models.length > 0 && (
            <Button size="sm" variant="ghost" onClick={addFallback}>
              + Add fallback
            </Button>
          )}
        </div>
      </div>

      {reasoningPicks.length > 0 && (
        <p role="status" className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
          <span className="font-medium">Slow model warning:</span>{" "}
          {reasoningPicks.join(", ")} {reasoningPicks.length === 1 ? "is a" : "are"} reasoning{" "}
          {reasoningPicks.length === 1 ? "model" : "models"} — it thinks before answering, so even a
          short answer can take a minute or more. Its budget is stretched to match (never past{" "}
          {Math.round(TASK_CHAIN_BUDGET_MS / 1000)}s for the whole chain), but a user-facing wand pinned
          to one will feel slow, and a run that outlives the budget is recorded as a{" "}
          <code>timeout</code> failure below. Check this version’s p95 in Analytics → Prompts
          before activating.
        </p>
      )}

      {/* Test BEFORE saving: activation requires a passing playground run of this
          exact template+model (server-enforced). */}
      <PlaygroundPanel task={task} template={template} model={model} models={models} variables={variables} />

      <div className="space-y-1">
        <Label className="text-xs text-muted-foreground">Change note</Label>
        <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What changed and why" />
      </div>

      {error && <p className="text-sm text-destructive">✗ {error}</p>}
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          disabled={busy || !template.trim() || !model}
          onClick={() => onSave({ template, model, fallbackModels: fallbacks, notes })}
        >
          {busy ? "Saving…" : "Save as new version"}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <span className="text-xs text-muted-foreground">
          Saves an inactive draft — activate it from the history below.
        </span>
      </div>
    </section>
  );
}

/** All versions, newest first, with per-version stats + an activate/rollback action. */
function VersionHistory({
  versions,
  busy,
  error,
  onActivate,
}: {
  versions: PromptVersion[];
  busy: boolean;
  error: string | null;
  onActivate: (v: PromptVersion) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const activeVersion = versions.find((v) => v.active)?.version ?? null;
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Version history</h2>
      {error && <p className="text-sm text-destructive">✗ {error}</p>}
      <ul className="space-y-2">
        {versions.map((v) => (
          <li key={v.id} className="rounded-lg border">
            <div className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm">
              <StatusBadge variant={v.active ? "active" : "info"} size="xs">
                v{v.version}
              </StatusBadge>
              {v.active && <span className="text-xs text-success">live</span>}
              <span className="text-muted-foreground">{v.model}</span>
              <span className="text-xs text-muted-foreground">
                {v.runCount} run{v.runCount === 1 ? "" : "s"} · mean {formatCost(v.meanCostMicro)} · accept{" "}
                {formatPct(v.acceptanceRate)}
              </span>
              <span className="ml-auto flex items-center gap-1">
                <Button size="sm" variant="ghost" onClick={() => setOpen(open === v.id ? null : v.id)}>
                  {open === v.id ? "Hide" : "View"}
                </Button>
                {!v.active && (
                  <Button
                    size="sm"
                    variant={activeVersion != null && v.version < activeVersion ? "outline" : "secondary"}
                    disabled={busy}
                    onClick={() => onActivate(v)}
                  >
                    {activeVersion != null && v.version < activeVersion ? "Roll back" : "Activate"}
                  </Button>
                )}
              </span>
            </div>
            {open === v.id && (
              <div className="space-y-2 border-t bg-muted/20 px-4 py-3">
                {v.notes && (
                  <p className="text-xs">
                    <span className="text-muted-foreground">Change note: </span>
                    {v.notes}
                  </p>
                )}
                <p suppressHydrationWarning className="text-xs text-muted-foreground">
                  {formatRelativeTime(new Date(v.createdAt).getTime())}
                  {v.createdBy ? ` · by ${v.createdBy}` : " · seed"}
                  {v.fallbackModels.length > 0 && ` · fallbacks: ${v.fallbackModels.join(" → ")}`}
                </p>
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md bg-background p-3 text-xs">
                  {v.template}
                </pre>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Diff any two versions (line-level). Defaults to the two most recent. */
function VersionDiff({ versions }: { versions: PromptVersion[] }) {
  const [aId, setAId] = useState<string>(versions[1]?.id ?? versions[0]?.id ?? "");
  const [bId, setBId] = useState<string>(versions[0]?.id ?? "");
  if (versions.length < 2) return null;

  const a = versions.find((v) => v.id === aId);
  const b = versions.find((v) => v.id === bId);
  const rows = a && b ? lineDiff(a.template, b.template) : [];

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Compare versions</h2>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Select className="w-auto" value={aId} onChange={(e) => setAId(e.target.value)} aria-label="version A">
          {versions.map((v) => (
            <option key={v.id} value={v.id}>
              v{v.version}
            </option>
          ))}
        </Select>
        <span className="text-muted-foreground">→</span>
        <Select className="w-auto" value={bId} onChange={(e) => setBId(e.target.value)} aria-label="version B">
          {versions.map((v) => (
            <option key={v.id} value={v.id}>
              v{v.version}
            </option>
          ))}
        </Select>
      </div>
      <pre className="max-h-96 overflow-auto rounded-md border bg-muted/20 p-3 text-xs leading-relaxed">
        {rows.map((r, i) => (
          <div
            key={i}
            className={
              r.op === "add"
                ? "bg-success/10 text-success"
                : r.op === "del"
                  ? "bg-destructive/10 text-destructive"
                  : ""
            }
          >
            <span className="select-none text-muted-foreground">
              {r.op === "add" ? "+ " : r.op === "del" ? "- " : "  "}
            </span>
            {r.text || " "}
          </div>
        ))}
      </pre>
    </section>
  );
}

/** R16 audit trail — activations, rollbacks, and raw-run access, newest first. */
function AuditTrail({ audit }: { audit: DetailView["audit"] }) {
  if (audit.length === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">Audit trail</h2>
      <ul className="space-y-1 text-xs text-muted-foreground">
        {audit.map((a, i) => (
          <li key={i} className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground">
              {a.action === "view_runs"
                ? `viewed ${a.runCount ?? 0} raw run(s)`
                : `${a.action === "rollback" ? "rolled back to" : "activated"} v${a.version ?? "?"}`}
            </span>
            <span>· {a.actorUserId}</span>
            <span suppressHydrationWarning>
              · {formatRelativeTime(new Date(a.createdAt).getTime())}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Recent runs — the deepest, most privacy-sensitive view. NOT loaded with the
 *  page: an explicit reveal fetches them, and the server logs the access (R15). */
function RecentRuns({ task }: { task: string }) {
  const [runs, setRuns] = useState<PromptRun[] | null>(null);
  const load = useAsyncAction(async () => {
    const d = await apiGet<{ runs: PromptRun[] }>(adminPromptRunsApi(task));
    setRuns(d.runs);
  });

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Recent runs</h2>
      <p className="text-xs text-muted-foreground">
        Raw user-authored input and output. Revealing it is logged to the audit trail (minimal-visibility policy).
      </p>
      {load.error && <p className="text-sm text-destructive">✗ {load.error}</p>}
      {runs === null ? (
        <Button size="sm" variant="outline" disabled={load.busy} onClick={() => load.run()}>
          {load.busy ? "Loading…" : "Show recent runs"}
        </Button>
      ) : runs.length === 0 ? (
        <p className="text-sm text-muted-foreground">No runs yet.</p>
      ) : (
        <ul className="space-y-2">
          {runs.map((r) => (
            <li key={r.id} className="space-y-1 rounded-lg border p-3 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                <StatusBadge variant="info" size="xs">
                  v{r.version ?? "?"}
                </StatusBadge>
                <span>attempt {r.attempt}</span>
                <span>· {r.model}</span>
                {r.outcome && <span>· {r.outcome}</span>}
                <span>· {formatCost(r.costMicro)}</span>
                {r.durationMs != null && <span>· {r.durationMs}ms</span>}
                {r.failureCode && (
                  <span className="font-medium text-destructive">· {r.failureCode}</span>
                )}
                <span suppressHydrationWarning className="ml-auto">
                  {formatRelativeTime(new Date(r.createdAt).getTime())}
                </span>
              </div>
              <details>
                <summary className="cursor-pointer select-none text-muted-foreground">input / output</summary>
                <div className="mt-1 space-y-1">
                  <pre className="whitespace-pre-wrap rounded bg-muted/40 p-2">{r.input}</pre>
                  <pre className="whitespace-pre-wrap rounded bg-muted/40 p-2">
                    {r.output ??
                      /* The chain's story per attempt — which model, which
                         failure, how long — instead of the old bare "failed". */
                      (r.failureDetail
                        ? `(no output — ${r.failureDetail})`
                        : "(no output — abandoned or still in flight)")}
                  </pre>
                  {r.outcome === "edited" && r.finalText != null && (
                    <pre className="whitespace-pre-wrap rounded bg-success/10 p-2">kept: {r.finalText}</pre>
                  )}
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
