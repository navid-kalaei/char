"use client";

import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { PROVIDERS, getProvider } from "@/lib/connection/providers";
import type { ProviderDef } from "@/lib/connection/providers";
import type { ConnectionProfile, ConnectionSettings } from "@/lib/settings/settings";
import type { InitialCharPanel, ModelInfo, SecretState } from "@/lib/connection/connection-types";
import { apiSend, ApiError } from "@/lib/api-client";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { useOpenRouterOAuth } from "@/lib/hooks/use-openrouter-oauth";
import { useConnectionTest } from "@/lib/hooks/use-connection-test";
import { useConnectionSettings } from "@/lib/hooks/use-connection-settings";
import { useConnectionProfiles } from "@/lib/hooks/use-connection-profiles";
import { SavedConnections } from "./connection-saved";
import { Field, NumberField, ProviderFieldInput } from "./connection-form-fields";
import { ApiKeyField, ByokModelPicker, CharModelPicker } from "./connection-form-sections";
import { CONNECTION_KEY_API, SETTINGS_API } from "@/lib/api-urls";
import { ReplyLengthPicker } from "@/components/reply-length-picker";

export function ConnectionForm({
  initial,
  profiles: initialProfiles,
  activeProfileId: initialActiveProfileId,
  keyState,
  proxyPasswordSet = false,
  initialChar,
}: {
  initial: ConnectionSettings;
  profiles: ConnectionProfile[];
  activeProfileId: string;
  keyState: Record<string, SecretState[] | null>;
  /** A proxy password is stored server-side (never sent here). Show "saved". */
  proxyPasswordSet?: boolean;
  /** Server-prefetched Char catalog + balance when the active source is managed
   *  (FE-12) — seeds useConnectionSettings so it renders without a mount fetch.
   *  Carries a per-source loaded/failed discriminant so an outage surfaces as an
   *  error rather than a fake empty state (audit #26). */
  initialChar?: InitialCharPanel;
}) {
  const router = useRouter();
  const [form, setForm] = useState<ConnectionSettings>(initial);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  // "live" only when the saved connection actually has usable credentials —
  // claiming "live" right after the user removed their key is a lie.
  const [saved, setSaved] = useState<"live" | "no-key" | null>(null);
  const [savedKeys, setSavedKeys] = useState(keyState);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const provider = resolveProvider(form.source);
  const isChar = provider.managed === true;

  // Char managed catalog: the branded models + the user's spendable balance,
  // loaded (via SWR) only when the "char" (managed) provider is selected.
  const {
    charModels,
    loadingChar,
    balanceUsd,
    catalogError,
    balanceError,
    retryCatalog,
    retryBalance,
    retryingCatalog,
    retryingBalance,
  } = useConnectionSettings(isChar, initialChar);

  // OpenRouter OAuth (PKCE) flow — generate/stash a verifier, bounce to the
  // authorize page, and exchange the returned ?code= for a server-side key.
  const { oauth, authorize } = useOpenRouterOAuth({
    isOpenRouter: provider.oauth === "openrouter",
    onAuthorized: (keys) => {
      setForm((prev) => ({ ...prev, source: "openrouter" }));
      if (keys) setSavedKeys(keys);
    },
  });

  // Is a key already stored server-side for this provider?
  const activeSecret = useMemo(() => {
    const arr = savedKeys[provider.secretKey];
    return Array.isArray(arr) ? arr.find((s) => s.active) ?? null : null;
  }, [savedKeys, provider.secretKey]);
  const hasSavedKey = Boolean(activeSecret);

  // BYOK connection test/probe + auto-loaded model list (POST /api/connection/test).
  const { models, setModels, loadingModels, test, setTest, runTest } = useConnectionTest({
    form,
    apiKey,
    provider,
    hasSavedKey,
    setApiKey,
    setSavedKeys,
    setModel: (id) => update("model", id),
    clearSaved: () => setSaved(null),
  });

  // Saved connections (the roster + switch/rename/delete). Loading a switched or
  // fallback profile resets the live form/key/probe state via onActivate.
  const profilesApi = useConnectionProfiles({
    initialProfiles,
    initialActiveId: initialActiveProfileId,
    router,
    onActivate: (connection) => {
      setForm(connection);
      setApiKey("");
      setModels([]);
      setTest({ kind: "idle" });
    },
    onClearSaved: () => setSaved(null),
    onError: (message) => setTest({ kind: "error", message }),
  });
  const { profiles, activeId, setProfiles, setActiveId, setNaming, setNewName } = profilesApi;

  // Models to offer: live results first, then any curated suggestions.
  const modelOptions = useMemo(() => {
    const ids = new Set<string>();
    const out: ModelInfo[] = [];
    for (const m of models) {
      if (!ids.has(m.id)) {
        ids.add(m.id);
        out.push(m);
      }
    }
    for (const id of provider.suggestedModels ?? []) {
      if (!ids.has(id)) {
        ids.add(id);
        out.push({ id });
      }
    }
    return out;
  }, [models, provider.suggestedModels]);

  // Always keep the currently-saved model selectable, even if it isn't in the
  // fetched/suggested list (e.g. a model persisted from a previous session).
  const selectableModels = useMemo(() => {
    if (!form.model || modelOptions.some((m) => m.id === form.model)) return modelOptions;
    return [{ id: form.model }, ...modelOptions];
  }, [modelOptions, form.model]);

  // Default the selection to the first branded model once the catalog loads (the
  // user picked "Char" but hasn't chosen a model, or their saved model is gone).
  // Reads the latest form.model/update (effect event) so it triggers only on the
  // catalog loading, not on every form edit.
  const selectDefaultModel = useEffectEvent(() => {
    const first = charModels[0];
    if (first && !charModels.some((m) => m.id === form.model)) {
      update("model", first.id);
    }
  });
  useEffect(() => {
    if (isChar && charModels.length > 0) selectDefaultModel();
  }, [isChar, charModels]);

  function update<K extends keyof ConnectionSettings>(key: K, value: ConnectionSettings[K]) {
    setSaved(null);
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function changeProvider(id: string) {
    const next = resolveProvider(id);
    setTest({ kind: "idle" });
    setModels([]);
    setApiKey("");
    setSaved(null);
    setForm((prev) => ({
      ...prev,
      source: id,
      // Snap to a sensible default model for the new provider.
      model: next.suggestedModels?.[0] ?? "",
    }));
  }

  const save = useAsyncAction(async (opts?: { asNewProfileName?: string }) => {
    setTest((t) => (t.kind === "error" ? { kind: "idle" } : t));
    // A stale "Saved" line must not outlive a failed re-save (it would also hide
    // the footer error, which shows only while nothing is marked saved).
    setSaved(null);
    // Will this connection have usable credentials once saved? Captured up
    // front because the key input is cleared after a successful write.
    const hasKey = Boolean(apiKey.trim()) || Boolean(activeSecret);
    const keyless =
      provider.id === "pollinations" || // free, no-key by design
      provider.id === "custom" || // local endpoints don't need a key
      Boolean(provider.proxyable && form.reverseProxy.trim()); // proxy auth replaces the key
    try {
      // Persist a newly-entered key first, so it's never lost on save.
      if (apiKey.trim() && provider.secretKey) {
        await apiSend("POST", CONNECTION_KEY_API, { source: form.source, value: apiKey.trim() });
        setSavedKeys((prev) => ({
          ...prev,
          [provider.secretKey]: [
            { id: "new", value: maskKey(apiKey.trim()), label: `${provider.label} (Char)`, active: true },
          ],
        }));
        setApiKey("");
      }
      // Keep the saved-connections list in lockstep: creating a new profile, or
      // syncing the active profile's snapshot to the just-edited form.
      let nextProfiles = profiles;
      let nextActiveId = activeId;
      if (opts?.asNewProfileName !== undefined) {
        const profile: ConnectionProfile = {
          id: crypto.randomUUID(),
          name: opts.asNewProfileName.trim() || profileLabel(form),
          connection: form,
        };
        nextProfiles = [...profiles, profile];
        nextActiveId = profile.id;
      } else if (activeId) {
        nextProfiles = profiles.map((p) =>
          p.id === activeId ? { ...p, connection: form } : p
        );
      }
      await apiSend("PUT", SETTINGS_API, {
        connection: form,
        connectionProfiles: nextProfiles,
        activeProfileId: nextActiveId,
      });
      setProfiles(nextProfiles);
      setActiveId(nextActiveId);
      if (opts?.asNewProfileName !== undefined) {
        setNaming(false);
        setNewName("");
      }
      setSaved(hasKey || keyless ? "live" : "no-key");
      router.refresh();
    } catch (err) {
      // Surface failures through the shared StatusPill (test state) with a
      // connection-specific message rather than useAsyncAction's generic line.
      // Deliberate throws above carry a user-facing message; a TypeError means
      // the fetch itself failed and its message is browser plumbing.
      const message =
        err instanceof Error && !(err instanceof TypeError)
          ? err.message
          : "Couldn't reach the server — check your internet connection and try again.";
      setTest({ kind: "error", message });
    }
  });

  async function clearKey() {
    if (!activeSecret) return;
    try {
      await apiSend("DELETE", CONNECTION_KEY_API, { source: form.source });
      // Only reflect removal once the server confirmed it — an optimistic
      // clear here used to mask failed deletes until the next page load.
      setSavedKeys((prev) => ({ ...prev, [provider.secretKey]: null }));
      setTest({ kind: "idle" });
      // Any "connection is live" claim is stale now that the key is gone.
      setSaved(null);
    } catch (err) {
      setTest({
        kind: "error",
        message:
          err instanceof ApiError
            ? err.message
            : "Couldn't reach the server — check your internet connection and try again.",
      });
    }
  }

  const popular = PROVIDERS.filter((p) => p.popular);
  const others = PROVIDERS.filter((p) => !p.popular);

  return (
    <div className="space-y-6">
      <SavedConnections
        profiles={profilesApi}
        saving={save.busy}
        canSave={Boolean(form.model.trim())}
        namePlaceholder={profileLabel(form)}
        onSaveNew={(name) => save.run({ asNewProfileName: name })}
      />

      {/* Provider */}
      <section className="space-y-4 rounded-xl border bg-card p-6">
        <header className="space-y-1">
          <h2 className="text-lg font-semibold">Provider</h2>
          <p className="text-sm text-muted-foreground">
            Choose where your model runs. {provider.blurb}
          </p>
        </header>
        <Field label="LLM provider">
          <Select value={form.source} onChange={(e) => changeProvider(e.target.value)}>
            <optgroup label="Popular">
              {popular.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="More providers">
              {others.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </optgroup>
          </Select>
        </Field>

        {/* API key */}
        {provider.secretKey ? (
          <ApiKeyField
            provider={provider}
            oauth={oauth}
            onAuthorize={authorize}
            activeSecret={activeSecret}
            apiKey={apiKey}
            setApiKey={setApiKey}
            showKey={showKey}
            onToggleShowKey={() => setShowKey((s) => !s)}
            onClearKey={clearKey}
          />
        ) : null}

        {/* Provider-specific fields */}
        {provider.fields?.map((f) => (
          <ProviderFieldInput
            key={f.key}
            field={f}
            value={form[f.key]}
            onChange={(v) => update(f.key, v)}
            placeholderOverride={
              f.key === "proxyPassword" && proxyPasswordSet && !form.proxyPassword
                ? "•••••••• saved — leave blank to keep"
                : undefined
            }
          />
        ))}
      </section>

      {/* Model — branded catalog for Char, test+free-text for BYOK providers. */}
      <section className="space-y-4 rounded-xl border bg-card p-6">
        <header className="space-y-1">
          <h2 className="text-lg font-semibold">{isChar ? "Choose a model" : "Test & model"}</h2>
          <p className="text-sm text-muted-foreground">
            {isChar
              ? "Pick a Char model. You pay per token from your prepaid balance — no API key needed."
              : "Verify your credentials, then pick the model to chat with."}
          </p>
        </header>

        {isChar ? (
          <CharModelPicker
            balanceUsd={balanceUsd}
            loading={loadingChar}
            models={charModels}
            catalogError={catalogError}
            balanceError={balanceError}
            onRetryCatalog={retryCatalog}
            onRetryBalance={retryBalance}
            retryingCatalog={retryingCatalog}
            retryingBalance={retryingBalance}
            selectedModel={form.model}
            onSelect={(id) => update("model", id)}
          />
        ) : (
          <ByokModelPicker
            test={test}
            onTest={runTest}
            model={form.model}
            selectableModels={selectableModels}
            onSelectModel={(id) => update("model", id)}
            loadingModels={loadingModels}
            listsModels={Boolean(provider.listsModels)}
            liveModelCount={models.length}
          />
        )}
      </section>

      {/* Advanced sampling */}
      <section className="space-y-4 rounded-xl border bg-card p-6">
        <button
          type="button"
          onClick={() => setShowAdvanced((s) => !s)}
          className="flex w-full items-center justify-between text-left"
        >
          <span className="text-lg font-semibold">Generation parameters</span>
          <span className="text-sm text-muted-foreground">{showAdvanced ? "Hide" : "Show"}</span>
        </button>
        {showAdvanced ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <NumberField label="Temperature" step={0.05} min={0} max={2} value={form.temperature} onChange={(v) => update("temperature", v)} />
            {/* The SAME picker the chat ⋯ menu mounts — no "Default" pill,
                because this screen IS the default. It writes one of the six
                values that exist; the server still accepts any int in range, so
                a legacy stored cap keeps working and shows as the step it
                actually behaves like. */}
            <div className="sm:col-span-2 flex flex-col gap-2">
              <span className="text-sm font-medium">Reply length</span>
              <ReplyLengthPicker
                value={form.maxTokens}
                onPick={(v) => update("maxTokens", v ?? 0)}
                idPrefix="settings-reply-length"
              />
              <p className="text-xs text-muted-foreground">
                The ceiling, not a target — a short beat stays short. Reasoning models get extra
                room for thinking on top. A chat can override this from its ⋯ menu.
              </p>
            </div>
            <NumberField label="Top P" step={0.01} min={0} max={1} value={form.topP} onChange={(v) => update("topP", v)} />
            <NumberField label="Frequency penalty" step={0.05} min={-2} max={2} value={form.frequencyPenalty} onChange={(v) => update("frequencyPenalty", v)} />
            <NumberField label="Presence penalty" step={0.05} min={-2} max={2} value={form.presencePenalty} onChange={(v) => update("presencePenalty", v)} />
            <NumberField
              label="Context window override"
              step={1024}
              min={0}
              max={2000000}
              value={form.contextWindowOverride}
              onChange={(v) => update("contextWindowOverride", v)}
              hint="Tokens. 0 = auto-detect. Only used when we can't detect the model's context window (e.g. custom or niche providers); otherwise the detected size wins. Set this to your model's real window so long chats aren't trimmed to the 8K default."
            />
          </div>
        ) : null}
      </section>

      <div className="flex items-center justify-end gap-3 rounded-xl border bg-card p-4">
        {/* A rejected save must be visible HERE too: the StatusPill lives in the
            BYOK key section, which a managed (Char) connection doesn't render, so
            without this a 400 from PUT /api/settings failed silently. */}
        {test.kind === "error" && saved === null ? (
          <span className="text-sm text-destructive" role="alert">
            {test.message}
          </span>
        ) : null}
        {saved === "live" ? (
          <span className="text-sm text-success">Saved — this connection is now live.</span>
        ) : saved === "no-key" ? (
          <span className="text-sm text-warning">
            Saved — but {provider.label} has no API key, so chats won’t work until you add one
            above.
          </span>
        ) : null}
        <Button onClick={() => save.run()} disabled={save.busy || !form.model.trim()}>
          {save.busy ? "Saving…" : "Save connection"}
        </Button>
      </div>
    </div>
  );
}

/**
 * The provider for a source id, or the first catalog entry as the default.
 * PROVIDERS is non-empty by construction (PROVIDER_DEFS), so the fallback is
 * always defined; the throw only guards an impossible empty catalog.
 */
function resolveProvider(id: string): ProviderDef {
  const provider = getProvider(id) ?? PROVIDERS[0];
  if (!provider) throw new Error("Provider catalog is empty");
  return provider;
}

/** Default label for an unnamed connection: "source · model". */
function profileLabel(c: ConnectionSettings): string {
  const model = c.model?.trim() || "default";
  return c.source ? `${c.source} · ${model}` : model;
}

function maskKey(value: string): string {
  if (value.length <= 10) return "*".repeat(10);
  return "*".repeat(7) + value.slice(-3);
}
