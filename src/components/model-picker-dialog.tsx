"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Check, Search, Star } from "lucide-react";
import { PROVIDERS, getProvider } from "@/lib/providers";
import { cn } from "@/lib/utils";
import { apiGet, apiSend } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { useIsClient } from "usehooks-ts";
import {
  ConnectionKeysSchema,
  ModelsResponseSchema,
  AppliedConnectionSchema,
} from "@/lib/validators";

export interface PickerProfile {
  id: string;
  name: string;
  source: string;
  model: string;
}

export interface ModelRef {
  source: string;
  model: string;
}

interface ModelInfo {
  id: string;
  name?: string;
}

interface SourceState {
  models: ModelInfo[];
  loading: boolean;
  error: boolean;
}

/** A keyboard-navigable result row. Either a saved profile or a (source, model) pick. */
type Row =
  | { kind: "model"; key: string; source: string; model: string; name: string }
  | { kind: "profile"; key: string; profileId: string; source: string; model: string; name: string };

interface Section {
  key: string;
  label: string;
  /** Right-aligned hint (e.g. count) shown next to the section header. */
  hint?: string;
  rows: Row[];
}

export interface AppliedConnection {
  source: string;
  sourceLabel: string;
  model: string;
  activeProfileId: string;
}

/**
 * The in-chat model picker — a command-palette modal that spans EVERY configured
 * source at once. It opens to a short curated list (favorites, recents, Char's
 * managed catalog, saved connections) so the common switch is one tap with no
 * scroll; typing searches across all providers' models together. Picking any row
 * switches source + model atomically via /api/connection/active.
 *
 * Centered card on desktop, full-screen sheet on mobile. Built on the app's
 * portal-modal conventions (backdrop blur, Escape/backdrop close, scroll lock).
 */
export function ModelPickerDialog({
  open,
  onClose,
  profiles,
  activeProfileId,
  activeSource,
  activeModel,
  initialFavorites,
  initialRecents,
  onApplied,
}: {
  open: boolean;
  onClose: () => void;
  profiles: PickerProfile[];
  activeProfileId: string;
  activeSource: string;
  activeModel: string;
  initialFavorites: ModelRef[];
  initialRecents: ModelRef[];
  onApplied: (data: AppliedConnection) => void;
}) {
  const mounted = useIsClient();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [favorites, setFavorites] = useState<ModelRef[]>(initialFavorites);
  const [bySource, setBySource] = useState<Record<string, SourceState>>({});
  // Latch so the model list loads only once per open (not state — a ref avoids a
  // synchronous setState in the load effect below).
  const loadedOnceRef = useRef(false);

  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Re-seed favorites when the server prop changes (during render — the
  // alternative to a prop→state sync effect).
  const [prevInitialFavorites, setPrevInitialFavorites] = useState(initialFavorites);
  if (prevInitialFavorites !== initialFavorites) {
    setPrevInitialFavorites(initialFavorites);
    setFavorites(initialFavorites);
  }

  const sameRef = (a: ModelRef, b: ModelRef) => a.source === b.source && a.model === b.model;
  const isFavorite = useCallback(
    (ref: ModelRef) => favorites.some((f) => sameRef(f, ref)),
    [favorites]
  );

  // The set of providers the user has a stored key for — drives which non-active
  // sources we enumerate. Loaded once per open and cached across re-opens by SWR
  // (keys for all providers coexist server-side, so listing a non-active source
  // reuses its saved key).
  const { data: keyData, error: keyError } = useApiQuery(
    open ? "/api/connection/key" : null,
    ConnectionKeysSchema,
    { revalidateOnFocus: false }
  );
  const configured = useMemo(() => {
    const keys = keyData?.keys ?? {};
    return PROVIDERS.filter(
      (p) => p.secretKey && Array.isArray(keys[p.secretKey]) && (keys[p.secretKey]?.length ?? 0) > 0
    ).map((p) => p.id);
  }, [keyData]);

  // Which sources to enumerate: Char's managed catalog + the active source +
  // every configured provider + every saved profile's source. Fetched per source
  // (progressively, so each section fills in as it resolves).
  const loadModels = useCallback(async () => {
    const sources = Array.from(
      new Set<string>([
        "char",
        activeSource,
        ...configured,
        ...profiles.map((p) => p.source),
      ])
    ).filter(Boolean);

    setBySource(
      Object.fromEntries(sources.map((s) => [s, { models: [], loading: true, error: false }]))
    );

    await Promise.all(
      sources.map(async (source) => {
        try {
          const data = await apiGet(
            `/api/connection/models?source=${encodeURIComponent(source)}`,
            ModelsResponseSchema
          );
          const models = Array.isArray(data.models) ? data.models : [];
          setBySource((prev) => ({ ...prev, [source]: { models, loading: false, error: false } }));
        } catch {
          setBySource((prev) => ({ ...prev, [source]: { models: [], loading: false, error: true } }));
        }
      })
    );
  }, [activeSource, profiles, configured]);

  // Load sources once the key listing has settled (resolved OR failed), so BYOK
  // provider sections aren't dropped by racing ahead of the key list — exactly
  // the sequential order the single combined fetch used to guarantee.
  const keysSettled = keyData !== undefined || keyError !== undefined;
  useEffect(() => {
    if (open && !loadedOnceRef.current && keysSettled) {
      loadedOnceRef.current = true;
      void loadModels();
    }
  }, [open, keysSettled, loadModels]);

  // Reset the search + selection when the palette opens (during render — the
  // alternative to a sync effect); focusing the input is a DOM side effect and
  // stays in the effect.
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setQuery("");
      setHighlight(0);
    }
  }
  useEffect(() => {
    if (open) requestAnimationFrame(() => searchRef.current?.focus());
  }, [open]);

  // Escape to close + lock body scroll while open.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, busy, onClose]);

  const nameFor = useCallback(
    (source: string, model: string) =>
      bySource[source]?.models.find((m) => m.id === model)?.name || model,
    [bySource]
  );

  // Build the section list (curated first, then one group per provider). When a
  // query is present, everything collapses into a single ranked "Results" group.
  const sections = useMemo<Section[]>(() => {
    const q = query.trim().toLowerCase();

    const modelRow = (source: string, m: ModelInfo): Row => ({
      kind: "model",
      key: `m:${source}:${m.id}`,
      source,
      model: m.id,
      name: m.name || m.id,
    });

    if (q) {
      // Flatten every loaded model + every profile into one matched list, ranked
      // so favorites and the managed catalog float above a big BYOK provider.
      const matches: { row: Row; rank: number }[] = [];
      const matchText = (text: string, label: string) =>
        text.toLowerCase().includes(q) || label.toLowerCase().includes(q);

      for (const [source, state] of Object.entries(bySource)) {
        const label = getProvider(source)?.label ?? source;
        for (const m of state.models) {
          if (!matchText(`${m.id} ${m.name ?? ""}`, label)) continue;
          const fav = isFavorite({ source, model: m.id });
          const rank = (fav ? 0 : 2) + (source === "char" ? 0 : 1);
          matches.push({ row: modelRow(source, m), rank });
        }
      }
      for (const p of profiles) {
        const label = getProvider(p.source)?.label ?? p.source;
        if (!matchText(`${p.name} ${p.model}`, label)) continue;
        matches.push({
          row: { kind: "profile", key: `p:${p.id}`, profileId: p.id, source: p.source, model: p.model, name: p.name },
          rank: -1,
        });
      }
      // De-dupe identical (source, model) model rows that appear via two sources.
      const seen = new Set<string>();
      const rows = matches
        .sort((a, b) => a.rank - b.rank)
        .filter(({ row }) => (seen.has(row.key) ? false : (seen.add(row.key), true)))
        .map((m) => m.row);
      const CAP = 60;
      return [
        {
          key: "results",
          label: "Results",
          hint: rows.length > CAP ? `showing ${CAP} of ${rows.length} — refine search` : undefined,
          rows: rows.slice(0, CAP),
        },
      ];
    }

    const out: Section[] = [];

    if (favorites.length) {
      out.push({
        key: "favorites",
        label: "Favorites",
        rows: favorites.map((f) => modelRow(f.source, { id: f.model, name: nameFor(f.source, f.model) })),
      });
    }

    const recents = initialRecents.filter((r) => !isFavorite(r));
    if (recents.length) {
      out.push({
        key: "recent",
        label: "Recent",
        rows: recents.map((r) => modelRow(r.source, { id: r.model, name: nameFor(r.source, r.model) })),
      });
    }

    const char = bySource["char"];
    if (char && (char.loading || char.models.length)) {
      out.push({
        key: "char",
        label: "Char — managed",
        hint: char.loading ? "loading…" : undefined,
        rows: char.models.map((m) => modelRow("char", m)),
      });
    }

    if (profiles.length) {
      out.push({
        key: "profiles",
        label: "Saved connections",
        rows: profiles.map((p) => ({
          kind: "profile" as const,
          key: `p:${p.id}`,
          profileId: p.id,
          source: p.source,
          model: p.model,
          name: p.name,
        })),
      });
    }

    // One section per other configured provider, in catalog order (char handled
    // above; popular providers already sort first in PROVIDERS).
    for (const provider of PROVIDERS) {
      if (provider.id === "char") continue;
      const state = bySource[provider.id];
      if (!state || (!state.loading && state.models.length === 0)) continue;
      out.push({
        key: `src:${provider.id}`,
        label: provider.label,
        hint: state.loading ? "loading…" : state.models.length > 1 ? `${state.models.length}` : undefined,
        rows: state.models.map((m) => modelRow(provider.id, m)),
      });
    }

    return out;
  }, [query, bySource, favorites, initialRecents, profiles, isFavorite, nameFor]);

  const flatRows = useMemo(() => sections.flatMap((s) => s.rows), [sections]);

  // True while any enumerated source is still resolving — distinguishes a genuine
  // "nothing to show" empty state from a list that just hasn't loaded yet.
  const anyLoading = useMemo(
    () => Object.values(bySource).some((s) => s.loading),
    [bySource]
  );

  // Clamp the highlighted index into range as a derived value (the alternative to
  // an effect that setState's when the result list shrinks). The stored index can
  // run past the end after a query narrows the list; reads use the clamped value.
  const clampedHighlight = flatRows.length ? Math.min(highlight, flatRows.length - 1) : 0;

  const apply = useCallback(
    async (payload: { profileId: string } | { source: string; model: string }) => {
      if (busy) return;
      setBusy(true);
      try {
        const data = await apiSend(
          "POST",
          "/api/connection/active",
          payload,
          AppliedConnectionSchema
        );
        onApplied(data);
        onClose();
      } catch {
        // Leave the prior selection intact; surface nothing — the pill is unchanged.
      } finally {
        setBusy(false);
      }
    },
    [busy, onApplied, onClose]
  );

  const selectRow = useCallback(
    (row: Row) => {
      if (row.kind === "profile") apply({ profileId: row.profileId });
      else apply({ source: row.source, model: row.model });
    },
    [apply]
  );

  const toggleFavorite = useCallback(
    async (ref: ModelRef) => {
      const pinned = !isFavorite(ref);
      setFavorites((prev) =>
        pinned ? [ref, ...prev.filter((f) => !sameRef(f, ref))] : prev.filter((f) => !sameRef(f, ref))
      );
      try {
        await apiSend("POST", "/api/connection/favorites", { ...ref, pinned });
      } catch {
        // Revert on failure.
        setFavorites((prev) =>
          pinned ? prev.filter((f) => !sameRef(f, ref)) : [ref, ...prev]
        );
      }
    },
    [isFavorite]
  );

  const onListKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlight(Math.min(flatRows.length - 1, clampedHighlight + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight(Math.max(0, clampedHighlight - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const row = flatRows[clampedHighlight];
      if (row) selectRow(row);
    }
  };

  if (!mounted || !open) return null;

  let rowIndex = -1;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Switch model"
      onClick={() => !busy && onClose()}
      className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/70 backdrop-blur-xs animate-in fade-in duration-150 sm:items-start sm:p-4 sm:pt-[10vh]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onListKeyDown}
        className="flex h-full w-full flex-col overflow-hidden border bg-card text-card-foreground shadow-2xl animate-in duration-150 sm:h-auto sm:max-h-[78vh] sm:max-w-lg sm:rounded-xl sm:zoom-in-95"
      >
        {/* Search header */}
        <div className="flex items-center gap-2 border-b px-4">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlight(0);
            }}
            placeholder="Search all models…"
            className="h-12 w-full bg-transparent text-sm outline-hidden placeholder:text-muted-foreground"
          />
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-accent"
          >
            Esc
          </button>
        </div>

        {/* Results */}
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto py-1">
          {flatRows.length === 0 ? (
            query.trim() ? (
              <p className="px-4 py-8 text-center text-sm text-muted-foreground">
                No models match “{query.trim()}”.
              </p>
            ) : anyLoading ? (
              <p className="px-4 py-8 text-center text-sm text-muted-foreground">
                Loading models…
              </p>
            ) : (
              // No managed catalog and no configured providers — point the user at
              // the one action that unlocks chatting: bring your own key.
              <div className="px-6 py-10 text-center">
                <p className="text-sm font-medium">No models available yet</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  Add your own provider API key to start chatting.
                </p>
                <Link
                  href="/connection"
                  onClick={onClose}
                  className="mt-4 inline-block rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90"
                >
                  Bring your own key →
                </Link>
              </div>
            )
          ) : (
            sections.map((section) => (
              <div key={section.key} className="py-1">
                <div className="flex items-center justify-between px-4 py-1">
                  <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                    {section.label}
                  </span>
                  {section.hint ? (
                    <span className="text-[11px] text-muted-foreground/70">{section.hint}</span>
                  ) : null}
                </div>
                {section.rows.map((row) => {
                  rowIndex += 1;
                  const idx = rowIndex;
                  const active =
                    row.kind === "profile"
                      ? row.profileId === activeProfileId
                      : row.source === activeSource && row.model === activeModel;
                  const fav = isFavorite({ source: row.source, model: row.model });
                  return (
                    <PickerRow
                      key={row.key}
                      row={row}
                      active={active}
                      highlighted={idx === clampedHighlight}
                      favorite={fav}
                      onSelect={() => selectRow(row)}
                      onHover={() => setHighlight(idx)}
                      onToggleFavorite={() => toggleFavorite({ source: row.source, model: row.model })}
                    />
                  );
                })}
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        <div className="border-t">
          <Link
            href="/connection"
            className="block px-4 py-3 text-sm text-muted-foreground hover:bg-accent"
          >
            Manage connections…
          </Link>
        </div>
      </div>
    </div>,
    document.body
  );
}

function PickerRow({
  row,
  active,
  highlighted,
  favorite,
  onSelect,
  onHover,
  onToggleFavorite,
}: {
  row: Row;
  active: boolean;
  highlighted: boolean;
  favorite: boolean;
  onSelect: () => void;
  onHover: () => void;
  onToggleFavorite: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);

  const providerLabel = getProvider(row.source)?.label ?? row.source;

  return (
    <div
      ref={ref}
      onMouseMove={onHover}
      className={cn(
        "flex items-center gap-2 px-4 py-2",
        highlighted && "bg-accent",
        active && !highlighted && "bg-accent/50"
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
      >
        <Check className={cn("h-4 w-4 shrink-0", active ? "opacity-100 text-primary" : "opacity-0")} aria-hidden />
        <span className="min-w-0 flex-1 truncate text-sm">{row.name}</span>
        <span className="shrink-0 rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
          {providerLabel}
        </span>
      </button>
      <button
        type="button"
        onClick={onToggleFavorite}
        aria-label={favorite ? "Unpin from favorites" : "Pin to favorites"}
        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-background hover:text-primary"
      >
        <Star className={cn("h-4 w-4", favorite && "fill-primary text-primary")} aria-hidden />
      </button>
    </div>
  );
}
