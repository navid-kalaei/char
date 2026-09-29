"use client";

// One branded model's row in the admin catalog editor: header badges + price, the
// quick-action button row, the ordered failover backends, and the panels (field
// form / delete confirm / backend form) the parent has opened for it. The parent
// owns which panel is open — it hands each card only its OWN slice, pre-filtered.

import { Button } from "@/components/ui/button";
import type { ModelHealth } from "@/lib/billing/char-health";
import type { AsyncAction } from "@/lib/hooks/use-async-action";
import {
  BackendForm,
  BackendsEditor,
  ModelFieldsForm,
  type Credential,
  type EditFn,
  type Model,
} from "./char-models-editor";
import type { AdminCatalogView } from "@/lib/billing/char-catalog";
import { bareSlug } from "@/lib/inference/routing-policy";

/** The hosts in the EFFECTIVE ignore list that the operator did NOT declare —
 *  i.e. what the host-health sweep quarantined (the only other writer). */
function quarantinedHosts(b: AdminCatalogView["catalog"][number]["backends"][number]): string[] {
  const declared = new Set((b.providerPrefs?.ignore ?? []).map(bareSlug));
  return (b.routing?.ignore ?? []).filter((slug) => !declared.has(slug));
}

/** "pin baseten/fp4→sail-research/fp4 · ignore together · latency · ceiling $2/$5.95"
 *  — the one-line read of what a managed call on this backend sends. */
function routingSummary(r: NonNullable<AdminCatalogView["catalog"][number]["backends"][number]["routing"]>): string {
  const bits: string[] = [];
  if (r.order?.length) bits.push(`pin ${r.order.join("→")}${r.allowFallbacks === false ? " (closed)" : ""}`);
  if (r.only?.length) bits.push(`only ${r.only.join(",")}`);
  if (r.ignore?.length) bits.push(`ignore ${r.ignore.join(",")}`);
  if (r.sort) bits.push(r.sort);
  if (r.requireParameters) bits.push("require_parameters");
  if (r.dataCollection === "deny") bits.push("no-train");
  if (r.maxPrice) bits.push(`ceiling $${r.maxPrice.prompt}/$${r.maxPrice.completion}`);
  return bits.length ? `routing: ${bits.join(" · ")}` : "routing: OpenRouter default";
}

/**
 * The open model-scoped panel — ONE slot per model, so opening the delete confirm
 * closes the field form and vice versa. (They used to be two independent flags
 * that nothing reset, so Edit-then-Delete on the same row rendered both at once.)
 */
export type ModelPanel = { modelId: string; mode: "edit" | "confirmDelete" };

/**
 * The open backend-row form. Deliberately a SEPARATE slot from ModelPanel: a
 * model's field form and one of its backend forms edit different fields with
 * different save actions, so they may legitimately be open at the same time.
 */
export type BackendPanel = { modelId: string; index: number };

/** The parent's quick-action wrapper around its throwing `submitEdit`. */
export type EditAction = AsyncAction<[Record<string, unknown>]>;

/** The catalog price is an ESTIMATE (cost-plus billing, 2026-09-06): users pay
 *  the provider's actual cost × MARGIN_TARGET, at most PRICE_CEILING_FACTOR × this. */
function Price({
  inputPerMillion,
  outputPerMillion,
  declared,
}: {
  inputPerMillion: number;
  outputPerMillion: number;
  /** The YAML price, when the estimate shown was auto-priced from the market. */
  declared?: { inputPerMillion: number; outputPerMillion: number };
}) {
  return (
    <span
      className="text-sm tabular-nums"
      title="Estimate under cost-plus billing: users pay the provider's actual cost × MARGIN_TARGET, at most PRICE_CEILING_FACTOR × this (cost-plus.ts)."
    >
      ~${inputPerMillion.toFixed(2)} in / ${outputPerMillion.toFixed(2)} out
      <span className="text-muted-foreground"> per 1M tok · estimate</span>
      {declared && (
        <span className="text-muted-foreground" title="Auto-priced from the market-tracking cost basis (cost-auto.ts); the YAML price is the fallback.">
          {" "}
          · auto (YAML ${declared.inputPerMillion.toFixed(2)}/${declared.outputPerMillion.toFixed(2)})
        </span>
      )}
    </span>
  );
}

export function ModelCard({
  model,
  isFirst,
  isLast,
  isDefault,
  backendLimit,
  health,
  credByName,
  credentials,
  panel,
  backendPanel,
  edit,
  submitEdit,
  onOpenPanel,
  onOpenBackend,
}: {
  model: Model;
  isFirst: boolean;
  isLast: boolean;
  isDefault: boolean;
  /** Min real backend context length (§11.18), if known — drives the advisory
   *  warning when the declared contextWindow exceeds it. */
  backendLimit: number | undefined;
  /** This model's entry in the last health report, if any (parent does the lookup). */
  health: ModelHealth | undefined;
  credByName: Map<string, Credential>;
  credentials: Credential[];
  /** Pre-filtered to this model by the parent — non-null only when it's ours. */
  panel: ModelPanel | null;
  backendPanel: BackendPanel | null;
  edit: EditAction;
  submitEdit: EditFn;
  onOpenPanel: (panel: ModelPanel | null) => void;
  onOpenBackend: (panel: BackendPanel | null) => void;
}) {
  return (
    <div className="rounded-lg border p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="font-semibold">{model.name}</h3>
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{model.id}</code>
          {!model.enabled && (
            <span className="text-xs text-red-600 dark:text-red-500">disabled</span>
          )}
          {model.enabled && !model.showToUsers && (
            <span className="text-xs text-muted-foreground">hidden from users</span>
          )}
          {isDefault && <span className="text-xs text-primary">default</span>}
          {/* Neutral, not violet — the design pack reserves violet for remix and
              the AI wand; this is a capability tag, not either of those. */}
          {model.reasoning && <span className="text-xs text-muted-foreground">reasoning</span>}
          {model.structuredOutput && (
            <span className="text-xs text-blue-600 dark:text-blue-400">structured output</span>
          )}
          {health &&
            (health.available ? (
              <span className="text-xs text-success">● available</span>
            ) : (
              <span className="text-xs text-red-600 dark:text-red-500">● unavailable</span>
            ))}
        </div>
        <Price inputPerMillion={model.inputPerMillion} outputPerMillion={model.outputPerMillion} declared={model.declaredPrice} />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          variant="ghost"
          disabled={edit.busy || isFirst}
          onClick={() => edit.run({ action: "moveModel", modelId: model.id, dir: "up" })}
          title="Move up"
        >
          ↑
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={edit.busy || isLast}
          onClick={() => edit.run({ action: "moveModel", modelId: model.id, dir: "down" })}
          title="Move down"
        >
          ↓
        </Button>
        <Button
          size="sm"
          variant={panel?.mode === "edit" ? "secondary" : "ghost"}
          disabled={edit.busy}
          onClick={() => onOpenPanel(panel?.mode === "edit" ? null : { modelId: model.id, mode: "edit" })}
        >
          {panel?.mode === "edit" ? "Close" : "Edit"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={edit.busy}
          onClick={() => edit.run({ action: "setEnabled", modelId: model.id, enabled: !model.enabled })}
        >
          {model.enabled ? "Disable" : "Enable"}
        </Button>
        {model.enabled && !isDefault && (
          <Button
            size="sm"
            variant="ghost"
            disabled={edit.busy}
            onClick={() => edit.run({ action: "setDefault", modelId: model.id })}
          >
            Set default
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={edit.busy}
          onClick={() =>
            edit.run({ action: "setStructured", modelId: model.id, structuredOutput: !model.structuredOutput })
          }
          title="Force provider structured output for memory extraction on this model"
        >
          {model.structuredOutput ? "Structured output: on" : "Structured output: off"}
        </Button>
        {panel?.mode === "confirmDelete" ? (
          <span className="ml-auto flex items-center gap-1">
            <span className="text-xs text-muted-foreground">Delete {model.id}?</span>
            <Button
              size="sm"
              variant="outline"
              className="border-red-500 text-red-600 dark:text-red-500"
              disabled={edit.busy}
              onClick={async () => {
                await edit.run({ action: "deleteModel", modelId: model.id });
                onOpenPanel(null);
              }}
            >
              Delete
            </Button>
            <Button size="sm" variant="ghost" disabled={edit.busy} onClick={() => onOpenPanel(null)}>
              Cancel
            </Button>
          </span>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto text-red-600 dark:text-red-500"
            disabled={edit.busy}
            onClick={() => onOpenPanel({ modelId: model.id, mode: "confirmDelete" })}
          >
            Delete
          </Button>
        )}
      </div>

      {panel?.mode === "edit" && (
        <ModelFieldsForm model={model} backendLimit={backendLimit} edit={submitEdit} onDone={() => onOpenPanel(null)} />
      )}

      {/* structuredOutput routes memory extraction through the strict-JSON
          generateObject path; a backend that can't do it hard-errors every
          turn. The flag isn't verified on save — link the admin to the
          pre-deploy capability guard. */}
      {model.structuredOutput && (
        <p className="mt-2 text-xs text-warning">
          ⚠ Structured output forces the strict-JSON extraction path. Verify the backend
          actually supports it with <code className="rounded bg-muted px-1 py-0.5">npm run check:catalog</code>{" "}
          (also runs pre-deploy) — a mis-flagged model silently stops writing memory.
        </p>
      )}
      {model.description && <p className="mt-1 text-sm text-muted-foreground">{model.description}</p>}
      <ol className="mt-3 space-y-1 text-sm">
        {model.backends.map((b, i) => {
          const bh = health?.backends.find((x) => x.priority === b.priority && x.credential === b.credential);
          if (backendPanel?.index === i) {
            return (
              <li key={i}>
                <BackendForm
                  model={model}
                  credentials={credentials}
                  index={i}
                  initial={b}
                  edit={submitEdit}
                  onDone={() => onOpenBackend(null)}
                />
              </li>
            );
          }
          return (
            // flex-wrap: a backend is ~10 cells of variable text, so the row
            // wraps rather than pushing its ml-auto actions off the card; the
            // routing and quarantine lines may break anywhere, since their
            // comma/arrow-joined host lists are one unbreakable token.
            <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1">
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
              {b.autoCost && (
                <span
                  className="text-xs text-muted-foreground"
                  title="Market-tracking cost basis applied by the nightly cost refresh (cost-auto.ts) — the estimate is priced from it. Reset with npm run cost:auto -- --reset <model>"
                >
                  auto cost ${b.autoCost.cost.inputPerMillion}/{b.autoCost.cost.outputPerMillion} since {b.autoCost.appliedAt.slice(0, 10)}
                </span>
              )}
              {b.routing && (
                <span className="min-w-0 wrap-anywhere text-xs text-muted-foreground" title="Effective OpenRouter routing (policy + declared prefs + quarantines + price ceiling)">
                  {routingSummary(b.routing)}
                </span>
              )}
              {quarantinedHosts(b).length > 0 && (
                <span
                  className="min-w-0 wrap-anywhere text-xs text-amber-700 dark:text-amber-400"
                  title="Taken out of routing by the nightly host-health sweep (expires after 7 days; release early with npm run host:quarantine -- --release <id>)"
                >
                  quarantined: {quarantinedHosts(b).join(", ")}
                </span>
              )}
              {bh &&
                (bh.ok ? (
                  <span className="text-success">✓ {bh.latencyMs}ms</span>
                ) : (
                  <span className="text-red-600 dark:text-red-500">
                    ✗ {bh.status ?? "—"} {bh.code ?? bh.error ?? "failed"}
                  </span>
                ))}
              <span className="ml-auto flex items-center gap-0.5">
                {model.backends.length > 1 && (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={edit.busy || i === 0}
                      onClick={() => edit.run({ action: "moveBackend", modelId: model.id, index: i, dir: "up" })}
                      title="Try earlier"
                    >
                      ↑
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={edit.busy || i === model.backends.length - 1}
                      onClick={() => edit.run({ action: "moveBackend", modelId: model.id, index: i, dir: "down" })}
                      title="Try later"
                    >
                      ↓
                    </Button>
                  </>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={edit.busy}
                  onClick={() => onOpenBackend({ modelId: model.id, index: i })}
                >
                  Edit
                </Button>
                {model.backends.length > 1 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-red-600 dark:text-red-500"
                    disabled={edit.busy}
                    onClick={() => edit.run({ action: "deleteBackend", modelId: model.id, index: i })}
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
      <BackendsEditor model={model} credentials={credentials} edit={submitEdit} />
    </div>
  );
}
