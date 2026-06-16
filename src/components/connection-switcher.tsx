"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getProvider } from "@/lib/providers";
import { cn } from "@/lib/utils";

export interface SwitcherProfile {
  id: string;
  name: string;
  source: string;
  model: string;
}

interface ModelInfo {
  id: string;
  name?: string;
}

/**
 * In-chat connection picker (chat header). Lists the user's saved connections
 * and the current provider's live models; selecting either rewrites the live
 * connection via /api/connection/active, which the next message picks up — no
 * trip to the settings page. Mirrors the ChatMenu dropdown pattern.
 */
export function ConnectionSwitcher({
  profiles,
  activeProfileId,
  activeSource,
  activeSourceLabel,
  activeModel,
}: {
  profiles: SwitcherProfile[];
  activeProfileId: string;
  activeSource: string;
  activeSourceLabel: string;
  activeModel: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Local mirror of the live connection so the pill + checkmarks update the
  // instant a switch lands, without waiting on the server-component refresh.
  const [profileId, setProfileId] = useState(activeProfileId);
  const [source, setSource] = useState(activeSource);
  const [sourceLabel, setSourceLabel] = useState(activeSourceLabel);
  const [model, setModel] = useState(activeModel);
  const [liveModels, setLiveModels] = useState<ModelInfo[]>([]);
  // Which source the loaded list belongs to — so we refetch after a provider switch.
  const [loadedSource, setLoadedSource] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");

  const activeProfile = profiles.find((p) => p.id === profileId);
  const label = activeProfile?.name || model || sourceLabel;

  async function loadModels(forSource: string) {
    if (loading || loadedSource === forSource) return;
    const prov = getProvider(forSource);
    // Loob (managed): models come from the admin catalog, not ST /status. Use the
    // keys-stripped public projection so the switcher lists branded models.
    if (prov?.managed) {
      setLoading(true);
      try {
        const res = await fetch("/api/loob-models");
        const data = (await res.json().catch(() => ({}))) as {
          models?: Array<{ id: string; name?: string }>;
        };
        setLiveModels(
          Array.isArray(data.models) ? data.models.map((m) => ({ id: m.id, name: m.name })) : []
        );
        setLoadedSource(forSource);
      } catch {
        setLiveModels([]);
      } finally {
        setLoading(false);
      }
      return;
    }
    // Non-listing providers (Claude, Perplexity…) have no live endpoint — use
    // their curated suggestions directly rather than paying a probe-generate.
    if (prov && !prov.listsModels) {
      setLiveModels((prov.suggestedModels ?? []).map((id) => ({ id })));
      setLoadedSource(forSource);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch("/api/connection/models");
      const data = (await res.json().catch(() => ({}))) as { models?: ModelInfo[] };
      setLiveModels(Array.isArray(data.models) ? data.models : []);
      setLoadedSource(forSource);
    } catch {
      setLiveModels([]);
    } finally {
      setLoading(false);
    }
  }

  function openMenu() {
    setOpen(true);
    setFilter("");
    loadModels(source);
  }

  async function apply(payload: { profileId: string } | { model: string }) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/connection/active", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error();
      const data = (await res.json()) as {
        source: string;
        sourceLabel: string;
        model: string;
        activeProfileId: string;
      };
      setProfileId(data.activeProfileId);
      setModel(data.model);
      if (data.source !== source) setLoadedSource(null); // provider changed → list is stale
      setSource(data.source);
      setSourceLabel(data.sourceLabel);
      setOpen(false);
      // Refresh server components so anything reading the connection (e.g. an
      // error banner's settings hint) reconciles with the new active model.
      router.refresh();
    } catch {
      // A failed switch leaves the prior selection intact — nothing to strand.
    } finally {
      setBusy(false);
    }
  }

  const shown = filter.trim()
    ? liveModels.filter((m) => {
        const q = filter.toLowerCase();
        return m.id.toLowerCase().includes(q) || (m.name ?? "").toLowerCase().includes(q);
      })
    : liveModels;

  return (
    <div className="relative">
      <Button
        variant="ghost"
        size="sm"
        onClick={() => (open ? setOpen(false) : openMenu())}
        disabled={busy}
        className="max-w-[45vw] gap-1.5 sm:max-w-[16rem]"
        title={`${sourceLabel} · ${model}`}
      >
        <span className="truncate text-xs">{label}</span>
        <span aria-hidden className="text-muted-foreground">
          ▾
        </span>
      </Button>
      {open ? (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} aria-hidden />
          <div className="absolute right-0 z-20 mt-1 w-72 max-w-[calc(100vw-1rem)] overflow-hidden rounded-md border bg-card text-card-foreground shadow-lg">
            <div className="flex max-h-[70vh] flex-col">
              {profiles.length > 0 ? (
                <div className="border-b py-1">
                  <p className="px-3 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    Saved connections
                  </p>
                  {profiles.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => apply({ profileId: p.id })}
                      className={cn(
                        "block w-full px-3 py-2 text-left hover:bg-accent",
                        p.id === profileId && "bg-accent/50"
                      )}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium">{p.name}</span>
                        {p.id === profileId ? (
                          <span className="shrink-0 text-xs text-primary">✓</span>
                        ) : null}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {getProvider(p.source)?.label ?? p.source} · {p.model}
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}

              <div className="flex min-h-0 flex-1 flex-col py-1">
                <p className="px-3 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  Models on {sourceLabel}
                </p>
                {liveModels.length > 8 ? (
                  <div className="px-2 pb-1">
                    <Input
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                      placeholder="Filter models…"
                      className="h-8"
                    />
                  </div>
                ) : null}
                <div className="min-h-0 flex-1 overflow-y-auto">
                  {loading ? (
                    <p className="px-3 py-2 text-sm text-muted-foreground">Loading models…</p>
                  ) : shown.length === 0 ? (
                    <p className="px-3 py-2 text-sm text-muted-foreground">
                      {liveModels.length === 0 ? "No models to list." : "No matches."}
                    </p>
                  ) : (
                    shown.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => apply({ model: m.id })}
                        className={cn(
                          "flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-accent",
                          m.id === model && "bg-accent/50"
                        )}
                      >
                        <span className="truncate">{m.name ?? m.id}</span>
                        {m.id === model ? (
                          <span className="shrink-0 text-xs text-primary">✓</span>
                        ) : null}
                      </button>
                    ))
                  )}
                </div>
              </div>

              <div className="border-t">
                <Link
                  href="/connection"
                  className="block px-3 py-2 text-sm text-muted-foreground hover:bg-accent"
                >
                  Manage connections…
                </Link>
              </div>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
