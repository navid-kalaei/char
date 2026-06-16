"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { ModelSelect } from "@/components/ui/model-select";
import { Textarea } from "@/components/ui/textarea";
import { PROVIDERS, getProvider, type ProviderField } from "@/lib/providers";
import type { ConnectionProfile, ConnectionSettings } from "@/lib/settings";
import { cn } from "@/lib/utils";

interface SecretState {
  id: string;
  value: string;
  label: string;
  active: boolean;
}

interface ModelInfo {
  id: string;
  name?: string;
}

/** A branded Loob catalog model as served by GET /api/loob-models (no backends/keys). */
interface PublicLoobModel {
  id: string;
  name: string;
  description: string;
  inputPerMillion: number;
  outputPerMillion: number;
  contextWindow?: number;
}

type TestState =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "ok"; count: number; listed: boolean }
  | { kind: "error"; message: string; detail?: string };

type OAuthState =
  | { kind: "idle" }
  | { kind: "redirecting" }
  | { kind: "exchanging" }
  | { kind: "ok" }
  | { kind: "error"; message: string };

const VERIFIER_STORAGE_KEY = "loob_openrouter_code_verifier";

/** PKCE: a high-entropy random verifier (base64url, ~43 chars). */
function generateCodeVerifier(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes.buffer);
}

/** PKCE S256 challenge: base64url(SHA-256(verifier)). */
async function generateCodeChallenge(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return base64UrlEncode(digest);
}

function base64UrlEncode(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let str = "";
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function ConnectionForm({
  initial,
  profiles: initialProfiles,
  activeProfileId: initialActiveProfileId,
  keyState,
  proxyPasswordSet = false,
}: {
  initial: ConnectionSettings;
  profiles: ConnectionProfile[];
  activeProfileId: string;
  keyState: Record<string, SecretState[] | null>;
  /** A proxy password is stored server-side (never sent here). Show "saved". */
  proxyPasswordSet?: boolean;
}) {
  const router = useRouter();
  const [form, setForm] = useState<ConnectionSettings>(initial);
  // Saved connections the user switches between (also surfaced in the chat header).
  const [profiles, setProfiles] = useState<ConnectionProfile[]>(initialProfiles);
  const [activeId, setActiveId] = useState(initialActiveProfileId);
  const [switching, setSwitching] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [test, setTest] = useState<TestState>({ kind: "idle" });
  const [saving, setSaving] = useState(false);
  // "live" only when the saved connection actually has usable credentials —
  // claiming "live" right after the user removed their key is a lie.
  const [saved, setSaved] = useState<"live" | "no-key" | null>(null);
  const [savedKeys, setSavedKeys] = useState(keyState);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [oauth, setOauth] = useState<OAuthState>({ kind: "idle" });
  // Loob managed catalog: the branded models + the user's spendable balance,
  // loaded when the "loob" (managed) provider is selected.
  const [loobModels, setLoobModels] = useState<PublicLoobModel[]>([]);
  const [loadingLoob, setLoadingLoob] = useState(false);
  const [balanceUsd, setBalanceUsd] = useState<number | null>(null);

  const provider = getProvider(form.source) ?? PROVIDERS[0];
  const isLoob = provider.managed === true;

  // Is a key already stored server-side for this provider?
  const activeSecret = useMemo(() => {
    const arr = savedKeys[provider.secretKey];
    return Array.isArray(arr) ? arr.find((s) => s.active) ?? null : null;
  }, [savedKeys, provider.secretKey]);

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

  // Auto-load the live model list on page load and whenever the provider
  // changes, so the dropdown is populated without a manual "Test" click. Only
  // for sources that enumerate models (free /status call) and that have usable
  // credentials — never auto-probe non-listing sources (that costs tokens).
  const hasSavedKey = Boolean(activeSecret);
  useEffect(() => {
    if (!provider.listsModels) return;
    const ready =
      hasSavedKey ||
      provider.id === "pollinations" ||
      (provider.id === "custom" && form.customUrl.trim().length > 0);
    if (!ready) return;

    let cancelled = false;
    setLoadingModels(true);
    fetch("/api/connection/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(form),
    })
      .then((r) => r.json())
      .then((data: { ok?: boolean; models?: ModelInfo[] }) => {
        if (!cancelled && data.ok && Array.isArray(data.models)) {
          setModels(data.models);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingModels(false);
      });
    return () => {
      cancelled = true;
    };
    // Re-fetch on provider switch or once a key becomes available. Intentionally
    // not depending on the whole form to avoid refetching on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider.id, hasSavedKey]);

  // When the Loob (managed) provider is selected, load the branded catalog and
  // the spendable balance. No key, no /status probe — models come from the
  // admin catalog (GET /api/loob-models is the keys-stripped projection).
  useEffect(() => {
    if (!isLoob) return;
    let cancelled = false;
    setLoadingLoob(true);
    fetch("/api/loob-models")
      .then((r) => r.json())
      .then((d: { models?: PublicLoobModel[] }) => {
        if (!cancelled && Array.isArray(d.models)) setLoobModels(d.models);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingLoob(false);
      });
    fetch("/api/billing/balance")
      .then((r) => r.json())
      .then((d: { availableUsd?: number }) => {
        if (!cancelled && typeof d.availableUsd === "number") setBalanceUsd(d.availableUsd);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isLoob]);

  // Default the selection to the first branded model once the catalog loads (the
  // user picked "Loob" but hasn't chosen a model, or their saved model is gone).
  useEffect(() => {
    if (isLoob && loobModels.length > 0 && !loobModels.some((m) => m.id === form.model)) {
      update("model", loobModels[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoob, loobModels]);

  function update<K extends keyof ConnectionSettings>(key: K, value: ConnectionSettings[K]) {
    setSaved(null);
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function changeProvider(id: string) {
    const next = getProvider(id) ?? PROVIDERS[0];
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

  async function runTest() {
    setTest({ kind: "testing" });
    setSaved(null);
    try {
      const res = await fetch("/api/connection/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, apiKey: apiKey.trim() || undefined }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        models?: ModelInfo[];
        listed?: boolean;
        error?: string;
        detail?: string;
      };
      if (!data.ok) {
        setTest({ kind: "error", message: data.error ?? "Connection failed", detail: data.detail });
        return;
      }
      const found = data.models ?? [];
      setModels(found);
      // If the saved model isn't in a freshly-fetched list, pick the first.
      if (found.length > 0 && !found.some((m) => m.id === form.model)) {
        update("model", found[0].id);
      }
      setTest({ kind: "ok", count: found.length, listed: Boolean(data.listed) });
      // The key was just written server-side — reflect that and clear the input.
      if (apiKey.trim()) {
        setSavedKeys((prev) => ({
          ...prev,
          [provider.secretKey]: [
            { id: "new", value: maskKey(apiKey.trim()), label: `${provider.label} (Loob)`, active: true },
          ],
        }));
        setApiKey("");
      }
    } catch {
      // A throw here is browser plumbing ("Failed to fetch") — not actionable.
      setTest({
        kind: "error",
        message: "Couldn't reach the server — check your internet connection and try again.",
      });
    }
  }

  async function save(opts?: { asNewProfileName?: string }) {
    setSaving(true);
    setTest((t) => (t.kind === "error" ? { kind: "idle" } : t));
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
        const kr = await fetch("/api/connection/key", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source: form.source, value: apiKey.trim() }),
        });
        if (!kr.ok) {
          const d = (await kr.json().catch(() => ({}))) as { error?: string };
          throw new Error(d.error ?? "Could not save API key");
        }
        setSavedKeys((prev) => ({
          ...prev,
          [provider.secretKey]: [
            { id: "new", value: maskKey(apiKey.trim()), label: `${provider.label} (Loob)`, active: true },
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
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          connection: form,
          connectionProfiles: nextProfiles,
          activeProfileId: nextActiveId,
        }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error ?? `Save failed (${res.status})`);
      }
      setProfiles(nextProfiles);
      setActiveId(nextActiveId);
      if (opts?.asNewProfileName !== undefined) {
        setNaming(false);
        setNewName("");
      }
      setSaved(hasKey || keyless ? "live" : "no-key");
      router.refresh();
    } catch (err) {
      // Deliberate throws above carry a user-facing message; a TypeError means
      // the fetch itself failed and its message is browser plumbing.
      const message =
        err instanceof Error && !(err instanceof TypeError)
          ? err.message
          : "Couldn't reach the server — check your internet connection and try again.";
      setTest({ kind: "error", message });
    } finally {
      setSaving(false);
    }
  }

  // Switch the live connection to a saved profile and load it into the form for
  // editing. Mirrors the chat-header switcher — clicking a profile here makes it
  // active immediately (server-side), no separate Save needed to switch.
  async function switchToProfile(p: ConnectionProfile) {
    setSwitching(p.id);
    try {
      const res = await fetch("/api/connection/active", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profileId: p.id }),
      });
      if (!res.ok) throw new Error();
      setForm(p.connection);
      setActiveId(p.id);
      setApiKey("");
      setModels([]);
      setTest({ kind: "idle" });
      setSaved(null);
    } catch {
      setTest({ kind: "error", message: "Couldn't switch connection. Try again in a moment." });
    } finally {
      setSwitching(null);
    }
  }

  // Persist a profile-list change (rename/delete) without touching the live
  // connection — unless the active profile was removed (then switch to a fallback).
  async function putProfiles(nextProfiles: ConnectionProfile[], nextActiveId: string, connection?: ConnectionSettings) {
    const res = await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        connectionProfiles: nextProfiles,
        activeProfileId: nextActiveId,
        ...(connection ? { connection } : {}),
      }),
    });
    if (!res.ok) {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(d.error ?? `Save failed (${res.status})`);
    }
    setProfiles(nextProfiles);
    setActiveId(nextActiveId);
  }

  async function renameProfile(id: string, name: string) {
    const next = profiles.map((p) => (p.id === id ? { ...p, name: name.trim() || p.name } : p));
    try {
      await putProfiles(next, activeId);
      setRenamingId(null);
    } catch {
      setTest({ kind: "error", message: "Couldn't rename the connection. Try again." });
    }
  }

  async function deleteProfile(id: string) {
    const next = profiles.filter((p) => p.id !== id);
    // Deleting the active connection: fall back to the first remaining one and
    // make it live so the chat is never left pointing at a deleted profile.
    const fallback = id === activeId ? next[0] ?? null : null;
    const nextActiveId = id === activeId ? fallback?.id ?? "" : activeId;
    try {
      await putProfiles(next, nextActiveId, fallback?.connection);
      if (fallback) {
        setForm(fallback.connection);
        setApiKey("");
        setModels([]);
        setTest({ kind: "idle" });
      }
      router.refresh();
    } catch {
      setTest({ kind: "error", message: "Couldn't delete the connection. Try again." });
    }
  }

  async function clearKey() {
    if (!activeSecret) return;
    try {
      const res = await fetch("/api/connection/key", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: form.source }),
      });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setTest({
          kind: "error",
          message: d.error ?? "Could not remove the key. Try again in a moment.",
        });
        return;
      }
      // Only reflect removal once the server confirmed it — an optimistic
      // clear here used to mask failed deletes until the next page load.
      setSavedKeys((prev) => ({ ...prev, [provider.secretKey]: null }));
      setTest({ kind: "idle" });
      // Any "connection is live" claim is stale now that the key is gone.
      setSaved(null);
    } catch {
      setTest({
        kind: "error",
        message: "Couldn't reach the server — check your internet connection and try again.",
      });
    }
  }

  // Kick off the OAuth (PKCE) flow — generate a verifier, stash it, and bounce
  // to the provider's authorize page. On return we land back here with ?code=.
  async function authorize() {
    if (provider.oauth !== "openrouter") return;
    try {
      setOauth({ kind: "redirecting" });
      const verifier = generateCodeVerifier();
      const challenge = await generateCodeChallenge(verifier);
      window.localStorage.setItem(VERIFIER_STORAGE_KEY, verifier);
      const callbackUrl = `${window.location.origin}/connection`;
      window.location.href =
        `https://openrouter.ai/auth?callback_url=${encodeURIComponent(callbackUrl)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256`;
    } catch (err) {
      setOauth({ kind: "error", message: err instanceof Error ? err.message : "Could not start authorization" });
    }
  }

  // On return from the provider, exchange the ?code= for a real key (server-side).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    if (!code) return;
    const verifier = window.localStorage.getItem(VERIFIER_STORAGE_KEY);
    // Clean the URL right away so a refresh can't replay the exchange.
    window.history.replaceState({}, "", window.location.pathname);
    if (!verifier) {
      setOauth({ kind: "error", message: "Authorization session expired — please try again." });
      return;
    }
    setOauth({ kind: "exchanging" });
    fetch("/api/connection/oauth/openrouter", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, codeVerifier: verifier }),
    })
      .then((r) => r.json())
      .then(async (data: { ok?: boolean; error?: string }) => {
        window.localStorage.removeItem(VERIFIER_STORAGE_KEY);
        if (!data.ok) {
          setOauth({ kind: "error", message: data.error ?? "Authorization failed" });
          return;
        }
        setOauth({ kind: "ok" });
        setForm((prev) => ({ ...prev, source: "openrouter" }));
        // Reflect the freshly-minted key (and trigger model auto-load).
        try {
          const ks = await fetch("/api/connection/key").then((r) => r.json());
          if (ks.keys) setSavedKeys(ks.keys);
        } catch {
          /* non-fatal: the badge just won't refresh until reload */
        }
      })
      .catch(() => {
        window.localStorage.removeItem(VERIFIER_STORAGE_KEY);
        setOauth({
          kind: "error",
          message: "Couldn't finish the authorization — check your connection and try again.",
        });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const popular = PROVIDERS.filter((p) => p.popular);
  const others = PROVIDERS.filter((p) => !p.popular);

  return (
    <div className="space-y-6">
      {/* Saved connections */}
      <section className="space-y-4 rounded-xl border bg-card p-6">
        <header className="space-y-1">
          <h2 className="text-lg font-semibold">Saved connections</h2>
          <p className="text-sm text-muted-foreground">
            Save a provider + model as a named connection, then switch between them in one
            tap — here or from the model picker in the chat header.
          </p>
        </header>
        <div className="space-y-2">
          {profiles.map((p) => {
            const active = p.id === activeId;
            const prov = getProvider(p.connection.source);
            if (renamingId === p.id) {
              return (
                <form
                  key={p.id}
                  className="flex items-center gap-2 rounded-md border px-3 py-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    renameProfile(p.id, renameValue);
                  }}
                >
                  <Input
                    value={renameValue}
                    autoFocus
                    onChange={(e) => setRenameValue(e.target.value)}
                  />
                  <Button type="submit" size="sm">
                    Save
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setRenamingId(null)}>
                    Cancel
                  </Button>
                </form>
              );
            }
            return (
              <div
                key={p.id}
                className={cn(
                  "flex items-center gap-2 rounded-md border px-3 py-2",
                  active && "border-primary/50 bg-primary/5"
                )}
              >
                <button
                  type="button"
                  onClick={() => switchToProfile(p)}
                  disabled={switching === p.id || active}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left disabled:cursor-default"
                >
                  <span className="truncate text-sm font-medium">{p.name}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {prov?.label ?? p.connection.source} · {p.connection.model}
                  </span>
                  {active ? (
                    <span className="shrink-0 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-[11px] text-primary">
                      Active
                    </span>
                  ) : switching === p.id ? (
                    <span className="shrink-0 text-[11px] text-muted-foreground">Switching…</span>
                  ) : null}
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setRenamingId(p.id);
                    setRenameValue(p.name);
                  }}
                >
                  Rename
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => deleteProfile(p.id)}
                  disabled={profiles.length === 1}
                >
                  Delete
                </Button>
              </div>
            );
          })}
        </div>
        {naming ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              save({ asNewProfileName: newName });
            }}
          >
            <Input
              value={newName}
              autoFocus
              placeholder={profileLabel(form)}
              onChange={(e) => setNewName(e.target.value)}
            />
            <Button type="submit" size="sm" disabled={saving || !form.model.trim()}>
              {saving ? "Saving…" : "Save as new"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setNaming(false);
                setNewName("");
              }}
            >
              Cancel
            </Button>
          </form>
        ) : (
          <Button type="button" variant="outline" size="sm" onClick={() => setNaming(true)}>
            + Save current as a new connection
          </Button>
        )}
      </section>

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
                  onClick={authorize}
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
                  <p className="text-xs text-emerald-300">
                    ✓ Authorized — a key was minted and saved automatically.
                  </p>
                ) : oauth.kind === "error" ? (
                  <p className="text-xs text-destructive">{oauth.message}</p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    One click — approve on {provider.label}, then you’re bounced back with a key
                    minted for Loob. No copy-paste.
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
              <div className="flex items-center justify-between gap-3 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm">
                <span className="flex min-w-0 flex-1 items-center gap-2 text-emerald-300">
                  <span aria-hidden>🔑</span>
                  <span className="block min-w-0 truncate">
                    Saved key <code className="text-emerald-200">{activeSecret.value}</code>
                    <span className="ml-1 text-muted-foreground">({activeSecret.label})</span>
                  </span>
                </span>
                <div className="flex items-center gap-1">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setApiKey(" ")}>
                    Replace
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={clearKey}>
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
                  placeholder={activeSecret ? "Enter a new key…" : "sk-…"}
                  onChange={(e) => setApiKey(e.target.value)}
                />
                <Button type="button" variant="outline" size="sm" onClick={() => setShowKey((s) => !s)}>
                  {showKey ? "Hide" : "Show"}
                </Button>
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              Stored securely on the server, not in your browser. Optional for local endpoints.
            </p>
          </div>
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

      {/* Model — branded catalog for Loob, test+free-text for BYOK providers. */}
      <section className="space-y-4 rounded-xl border bg-card p-6">
        <header className="space-y-1">
          <h2 className="text-lg font-semibold">{isLoob ? "Choose a model" : "Test & model"}</h2>
          <p className="text-sm text-muted-foreground">
            {isLoob
              ? "Pick a Loob model. You pay per token from your prepaid balance — no API key needed."
              : "Verify your credentials, then pick the model to chat with."}
          </p>
        </header>

        {isLoob ? (
          <div className="space-y-3">
            {balanceUsd !== null ? (
              <p className="text-sm text-muted-foreground">
                Spendable balance: <span className="font-medium text-foreground">${balanceUsd.toFixed(2)}</span>
              </p>
            ) : null}
            {loadingLoob ? (
              <p className="text-sm text-muted-foreground">Loading models…</p>
            ) : loobModels.length === 0 ? (
              <p className="text-sm text-amber-300">
                No Loob models are available right now. Ask an administrator to configure the catalog.
              </p>
            ) : (
              <div className="space-y-2" role="radiogroup" aria-label="Loob models">
                {loobModels.map((m) => {
                  const selected = form.model === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => update("model", m.id)}
                      className={cn(
                        "flex w-full flex-col gap-1 rounded-lg border p-4 text-left transition-colors",
                        selected
                          ? "border-primary bg-primary/5 ring-1 ring-primary"
                          : "border-border hover:border-primary/50"
                      )}
                    >
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="font-medium">{m.name}</span>
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                          ${m.inputPerMillion.toFixed(2)} in / ${m.outputPerMillion.toFixed(2)} out per 1M
                        </span>
                      </div>
                      {m.description ? (
                        <span className="text-sm text-muted-foreground">{m.description}</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" variant="outline" onClick={runTest} disabled={test.kind === "testing"}>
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
                value={form.model}
                options={selectableModels}
                onChange={(id) => update("model", id)}
                disabled={loadingModels && selectableModels.length === 0}
                placeholder={
                  loadingModels
                    ? "Loading models…"
                    : provider.listsModels && models.length === 0
                      ? "Test the connection to load models…"
                      : "Select a model…"
                }
              />
              {loadingModels ? (
                <span className="text-xs text-muted-foreground">Loading available models…</span>
              ) : selectableModels.length > 0 ? (
                <span className="text-xs text-muted-foreground">
                  {models.length > 0
                    ? `${models.length} model${models.length === 1 ? "" : "s"} available.`
                    : "Suggested models for this provider."}
                </span>
              ) : null}
            </Field>
          </>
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
            <NumberField label="Max tokens" step={1} min={1} value={form.maxTokens} onChange={(v) => update("maxTokens", v)} hint="Reply length cap. Too low (under ~150) cuts replies off mid-sentence. SillyTavern's default is 300." />
            <NumberField label="Top P" step={0.01} min={0} max={1} value={form.topP} onChange={(v) => update("topP", v)} />
            <NumberField label="Frequency penalty" step={0.05} min={-2} max={2} value={form.frequencyPenalty} onChange={(v) => update("frequencyPenalty", v)} />
            <NumberField label="Presence penalty" step={0.05} min={-2} max={2} value={form.presencePenalty} onChange={(v) => update("presencePenalty", v)} />
          </div>
        ) : null}
      </section>

      <div className="flex items-center justify-end gap-3 rounded-xl border bg-card p-4">
        {saved === "live" ? (
          <span className="text-sm text-emerald-300">Saved — this connection is now live.</span>
        ) : saved === "no-key" ? (
          <span className="text-sm text-amber-300">
            Saved — but {provider.label} has no API key, so chats won’t work until you add one
            above.
          </span>
        ) : null}
        <Button onClick={() => save()} disabled={saving || !form.model.trim()}>
          {saving ? "Saving…" : "Save connection"}
        </Button>
      </div>
    </div>
  );
}

function StatusPill({ test }: { test: TestState }) {
  if (test.kind === "idle") return null;
  if (test.kind === "testing") {
    return <span className="text-sm text-muted-foreground">Reaching the provider…</span>;
  }
  if (test.kind === "ok") {
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-sm text-emerald-300">
        ✓ Connected{test.listed ? ` — ${test.count} models` : " — credentials valid"}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-destructive/40 bg-destructive/10 px-3 py-1 text-sm text-destructive">
      ✕ {test.message}
    </span>
  );
}

function ProviderFieldInput({
  field,
  value,
  onChange,
  placeholderOverride,
}: {
  field: ProviderField;
  value: string;
  onChange: (v: string) => void;
  placeholderOverride?: string;
}) {
  return (
    <Field label={field.label}>
      {field.type === "textarea" ? (
        <Textarea
          value={value}
          rows={3}
          placeholder={placeholderOverride ?? field.placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <Input
          type={field.type === "password" ? "password" : "text"}
          value={value}
          placeholder={placeholderOverride ?? field.placeholder}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {field.help ? <span className="text-xs text-muted-foreground">{field.help}</span> : null}
    </Field>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <Label>{label}</Label>
      {children}
    </label>
  );
}

function NumberField({
  label,
  value,
  onChange,
  step,
  min,
  max,
  hint,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  hint?: string;
}) {
  return (
    <Field label={label}>
      <Input
        type="number"
        step={step}
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
    </Field>
  );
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
