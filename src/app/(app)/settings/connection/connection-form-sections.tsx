import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ModelSelect } from "@/components/ui/model-select";
import { cn } from "@/lib/utils";
import type { ProviderDef } from "@/lib/connection/providers";
import type {
  ModelInfo,
  OAuthState,
  PublicCharModel,
  SecretState,
  TestState,
} from "@/lib/connection/connection-types";
import { MARGIN_TARGET, PRICE_CEILING_FACTOR } from "@/lib/billing/margin-policy";
import { Field, StatusPill } from "./connection-form-fields";

/** What a catalog price means under cost-plus billing (`billing/cost-plus.ts`),
 *  derived from the policy constants so the copy can't drift from the charge. */
const PRICE_NOTE = `Estimate. You pay the provider's actual cost ×${MARGIN_TARGET} for each reply — never more than ${PRICE_CEILING_FACTOR}× this.`;

/**
 * The API-key block for a BYOK provider: the OAuth authorize flow (OpenRouter),
 * the saved-key chip, and the paste-a-key input — the three-way branch the
 * connection form used to inline.
 */
export function ApiKeyField({
  provider,
  oauth,
  onAuthorize,
  activeSecret,
  apiKey,
  setApiKey,
  showKey,
  onToggleShowKey,
  onClearKey,
}: {
  provider: ProviderDef;
  oauth: OAuthState;
  onAuthorize: () => void;
  activeSecret: SecretState | null;
  apiKey: string;
  setApiKey: (value: string) => void;
  showKey: boolean;
  onToggleShowKey: () => void;
  onClearKey: () => void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label>API key</Label>
        {provider.keyUrl ? (
          <a
            href={provider.keyUrl}
            target="_blank"
            rel="noreferrer"
            className="text-xs text-primary hover:underline"
          >
            Get a key ↗
          </a>
        ) : null}
      </div>
      {provider.oauth ? (
        <div className="space-y-2">
          <Button
            type="button"
            onClick={onAuthorize}
            disabled={oauth.kind === "redirecting" || oauth.kind === "exchanging"}
            className="w-full"
          >
            {oauth.kind === "redirecting"
              ? "Redirecting…"
              : oauth.kind === "exchanging"
                ? "Finishing authorization…"
                : activeSecret
                  ? `Re-authorize with ${provider.label}`
                  : `Authorize with ${provider.label}`}
          </Button>
          {oauth.kind === "ok" ? (
            <p className="text-xs text-success">
              ✓ Authorized — a key was minted and saved automatically.
            </p>
          ) : oauth.kind === "error" ? (
            <p className="text-xs text-destructive">{oauth.message}</p>
          ) : (
            <p className="text-xs text-muted-foreground">
              One click — approve on {provider.label}, then you’re bounced back with a key
              minted for Char. No copy-paste.
            </p>
          )}
          <div className="flex items-center gap-3 py-1 text-[11px] uppercase tracking-wide text-muted-foreground">
            <span className="h-px flex-1 bg-border" />
            or paste a key
            <span className="h-px flex-1 bg-border" />
          </div>
        </div>
      ) : null}
      {activeSecret && !apiKey ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-success/30 bg-success/10 px-3 py-2 text-sm">
          <span className="flex min-w-0 flex-1 items-center gap-2 text-success">
            <span aria-hidden>🔑</span>
            <span className="block min-w-0 truncate">
              Saved key <code className="text-success">{activeSecret.value}</code>
              <span className="ml-1 text-muted-foreground">({activeSecret.label})</span>
            </span>
          </span>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="sm" onClick={() => setApiKey(" ")}>
              Replace
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onClearKey}>
              Remove
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 gap-2">
          <Input
            type={showKey ? "text" : "password"}
            value={apiKey}
            autoComplete="off"
            spellCheck={false}
            // "Show" flips this to type="text", where a phone would capitalise
            // and autocorrect the key.
            autoCapitalize="none"
            autoCorrect="off"
            placeholder={activeSecret ? "Enter a new key…" : "sk-…"}
            onChange={(e) => setApiKey(e.target.value)}
          />
          <Button type="button" variant="outline" size="sm" onClick={onToggleShowKey}>
            {showKey ? "Hide" : "Show"}
          </Button>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Stored securely on the server, not in your browser. Optional for local endpoints.
      </p>
    </div>
  );
}

/** An inline "couldn't load" affordance with a Retry button — used per section
 *  so a balance/catalog outage surfaces honestly instead of masquerading as an
 *  empty product state (audit #26). `text-destructive` (not the amber empty-state
 *  note) marks it as a genuine failure. */
function LoadError({
  message,
  onRetry,
  retrying,
  retryLabel,
}: {
  message: string;
  onRetry: () => void;
  retrying: boolean;
  retryLabel: string;
}) {
  return (
    <div role="alert" aria-live="polite" className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="text-sm text-destructive">{message}</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={onRetry}
        disabled={retrying}
        aria-label={retryLabel}
      >
        {retrying ? "Retrying…" : "Retry"}
      </Button>
    </div>
  );
}

/** Char's managed catalog as a radiogroup of priced model cards. */
export function CharModelPicker({
  balanceUsd,
  loading,
  models,
  catalogError,
  balanceError,
  onRetryCatalog,
  onRetryBalance,
  retryingCatalog,
  retryingBalance,
  selectedModel,
  onSelect,
}: {
  balanceUsd: number | null;
  loading: boolean;
  models: PublicCharModel[];
  /** The catalog / balance failed to load — show retry, not an empty state. */
  catalogError: boolean;
  balanceError: boolean;
  onRetryCatalog: () => void;
  onRetryBalance: () => void;
  retryingCatalog: boolean;
  retryingBalance: boolean;
  selectedModel: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="space-y-3">
      {balanceError ? (
        <LoadError
          message="Couldn’t load your balance."
          onRetry={onRetryBalance}
          retrying={retryingBalance}
          retryLabel="Retry loading your balance"
        />
      ) : balanceUsd !== null ? (
        <p className="text-sm text-muted-foreground">
          Spendable balance:{" "}
          <span className="font-medium text-foreground">${balanceUsd.toFixed(2)}</span>
        </p>
      ) : null}
      {catalogError ? (
        <LoadError
          message="Couldn’t load the model catalog."
          onRetry={onRetryCatalog}
          retrying={retryingCatalog}
          retryLabel="Retry loading models"
        />
      ) : loading ? (
        <p className="text-sm text-muted-foreground">Loading models…</p>
      ) : models.length === 0 ? (
        <p className="text-sm text-warning">
          No Char models are available right now. Ask an administrator to configure the catalog.
        </p>
      ) : (
        // A plain wrapper, not a fragment: the outer space-y must not see the
        // (desktop-hidden) note as a sibling and pad the list.
        <div>
          {/* Each price's `title` never shows on touch, so a phone gets the
              same sentence once, above the list. */}
          <p className="mb-3 hidden text-xs text-muted-foreground pointer-coarse:block">{PRICE_NOTE}</p>
          <div className="space-y-2" role="radiogroup" aria-label="Char models">
            {models.map((m) => {
              const selected = selectedModel === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => onSelect(m.id)}
                  className={cn(
                    "flex w-full flex-col gap-1 rounded-lg border p-4 text-left transition-colors",
                    selected
                      ? "border-primary bg-primary/5 ring-1 ring-primary"
                      : "border-border hover:border-primary/50"
                  )}
                >
                  {/* Wraps: on a phone the price takes its own line rather than
                      starving the name to nothing. */}
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="truncate font-medium">{m.name}</span>
                      {m.version ? (
                        <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
                          {m.version}
                        </span>
                      ) : null}
                    </span>
                    <span
                      className="shrink-0 text-xs tabular-nums text-muted-foreground"
                      title={PRICE_NOTE}
                    >
                      ~${m.inputPerMillion.toFixed(2)} in / ${m.outputPerMillion.toFixed(2)} out per 1M · est.
                    </span>
                  </div>
                  {m.description ? (
                    <span className="text-sm text-muted-foreground">{m.description}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/** BYOK provider: the test/probe button + the model dropdown it populates. */
export function ByokModelPicker({
  test,
  onTest,
  model,
  selectableModels,
  onSelectModel,
  loadingModels,
  listsModels,
  liveModelCount,
}: {
  test: TestState;
  onTest: () => void;
  model: string;
  selectableModels: ModelInfo[];
  onSelectModel: (id: string) => void;
  loadingModels: boolean;
  listsModels: boolean;
  liveModelCount: number;
}) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" onClick={onTest} disabled={test.kind === "testing"}>
          {test.kind === "testing" ? "Testing…" : "Test connection"}
        </Button>
        <StatusPill test={test} />
      </div>

      {test.kind === "error" && test.detail ? (
        <pre className="max-h-32 overflow-auto rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">
          {test.detail}
        </pre>
      ) : null}

      <Field label="Model">
        <ModelSelect
          value={model}
          options={selectableModels}
          onChange={onSelectModel}
          disabled={loadingModels && selectableModels.length === 0}
          placeholder={
            loadingModels
              ? "Loading models…"
              : listsModels && liveModelCount === 0
                ? "Test the connection to load models…"
                : "Select a model…"
          }
        />
        {loadingModels ? (
          <span className="text-xs text-muted-foreground">Loading available models…</span>
        ) : selectableModels.length > 0 ? (
          <span className="text-xs text-muted-foreground">
            {liveModelCount > 0
              ? `${liveModelCount} model${liveModelCount === 1 ? "" : "s"} available.`
              : "Suggested models for this provider."}
          </span>
        ) : null}
      </Field>
    </>
  );
}
