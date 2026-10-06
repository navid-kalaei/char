"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Check, ChevronRight, Search, Star } from "lucide-react";
import { getProvider } from "@/lib/connection/providers";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { cn } from "@/lib/utils";
import { apiSend } from "@/lib/api-client";
import { useModelSources } from "@/lib/hooks/use-model-sources";
import { useIsClient } from "usehooks-ts";
import type { z } from "zod";
import { sameModelRef } from "@/lib/settings/settings-schema";
import { AppliedConnectionSchema } from "@/lib/validators";
import { CONNECTION_PATH } from "@/lib/app-urls";
import { CONNECTION_ACTIVE_API, CONNECTION_FAVORITES_API } from "@/lib/api-urls";
import {
  buildSections,
  type ModelRef,
  type PickerProfile,
  type Row,
  type Section,
} from "./model-picker-sections";

// Re-exported: the chat panel and connection switcher still import these here.
export type { ModelRef, PickerProfile };

/** The `/api/connection/active` response — inferred from the schema it's parsed with. */
export type AppliedConnection = z.infer<typeof AppliedConnectionSchema>;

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
  /** `modelName` is the label this picker showed for the model (catalog name, else id). */
  onApplied: (data: AppliedConnection, modelName: string) => void;
}) {
  const mounted = useIsClient();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [favorites, setFavorites] = useState<ModelRef[]>(initialFavorites);
  const { bySource, anyLoading } = useModelSources(open, activeSource, profiles);

  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Re-seed favorites when the server prop changes (during render — the
  // alternative to a prop→state sync effect).
  const [prevInitialFavorites, setPrevInitialFavorites] = useState(initialFavorites);
  if (prevInitialFavorites !== initialFavorites) {
    setPrevInitialFavorites(initialFavorites);
    setFavorites(initialFavorites);
  }

  const isFavorite = useCallback(
    (ref: ModelRef) => favorites.some((f) => sameModelRef(f, ref)),
    [favorites]
  );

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

  // Escape · scroll lock · focus trap (`locked: busy` keeps a mid-switch dialog
  // from vanishing). The rAF autofocus above still wins for the search input:
  // it runs after this hook's synchronous focus-in.
  const cardRef = useDialogChrome<HTMLDivElement>(open, onClose, { locked: busy });

  const sections = useMemo<Section[]>(
    () => buildSections({ query, bySource, favorites, recents: initialRecents, profiles }),
    [query, bySource, favorites, initialRecents, profiles]
  );

  const flatRows = useMemo(() => sections.flatMap((s) => s.rows), [sections]);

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
          CONNECTION_ACTIVE_API,
          payload,
          AppliedConnectionSchema
        );
        // The label this picker shows for the model (audit N2) — so the ⋯ hint
        // never falls back to an internal catalog id like `char-deep-0813`.
        const name = bySource[data.source]?.models.find((m) => m.id === data.model)?.name;
        onApplied(data, name || data.model);
        onClose();
      } catch {
        // Leave the prior selection intact; surface nothing — the pill is unchanged.
      } finally {
        setBusy(false);
      }
    },
    [busy, bySource, onApplied, onClose]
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
        pinned ? [ref, ...prev.filter((f) => !sameModelRef(f, ref))] : prev.filter((f) => !sameModelRef(f, ref))
      );
      try {
        await apiSend("POST", CONNECTION_FAVORITES_API, { ...ref, pinned });
      } catch {
        // Revert on failure.
        setFavorites((prev) =>
          pinned ? prev.filter((f) => !sameModelRef(f, ref)) : [ref, ...prev]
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
      className="fixed inset-0 z-dialog flex items-stretch justify-center bg-black/70 backdrop-blur-xs animate-in fade-in duration-150 sm:items-start sm:p-4 sm:pt-[10vh]"
    >
      <div
        ref={cardRef}
        tabIndex={-1}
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
            aria-label="Search all models"
            // Enter picks the highlighted (top) model, so the key says "go".
            enterKeyHint="go"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="h-12 w-full bg-transparent text-base outline-hidden sm:text-sm placeholder:text-muted-foreground"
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
                  href={CONNECTION_PATH}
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

        {/* Footer — reads as a CONTROL, not card padding: the card's edge is
            near-invisible on the scrim, and a full-width muted link flush with
            that edge was being hit by users aiming for "outside the modal". */}
        <div className="border-t bg-muted/40">
          <Link
            href={CONNECTION_PATH}
            className="flex items-center justify-between px-4 py-3 text-sm text-foreground/80 hover:bg-accent hover:text-foreground"
          >
            <span>Manage connections</span>
            <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden />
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
        {row.kind === "model" && row.version ? (
          <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
            {row.version}
          </span>
        ) : null}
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
