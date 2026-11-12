"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Check, ChevronRight, Search, Star } from "lucide-react";
import { getProvider, MANAGED_SOURCE } from "@/lib/connection/providers";
import { Modal } from "@/components/ui/modal";
import { cn } from "@/lib/utils";
import { apiGet, apiSend } from "@/lib/api-client";
import { useModelSources } from "@/lib/hooks/use-model-sources";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import type { z } from "zod";
import { sameModelRef } from "@/lib/settings/settings-schema";
import { AppliedConnectionSchema, ModelsResponseSchema } from "@/lib/validators";
import { CONNECTION_PATH } from "@/lib/app-urls";
import { CONNECTION_ACTIVE_API, CONNECTION_FAVORITES_API, connectionModelsApi } from "@/lib/api-urls";
import {
  buildSections,
  type ModelRef,
  type PickerProfile,
  type Row,
  type Section,
  type SourceState,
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
 * The shared `Modal` shell: a swipe-to-dismiss bottom sheet on a phone, a
 * centered card from `sm` (M-22 — it was a hand-rolled full-screen takeover with
 * an "Esc" button and no title, the desktop palette squeezed onto a phone).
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
  privateChat = false,
}: {
  /** Opened from a private chat: models with no zero-retention provider are
   *  listed but not selectable. Outside one the picker is unchanged. */
  privateChat?: boolean;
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
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [favorites, setFavorites] = useState<ModelRef[]>(initialFavorites);
  const { bySource: loaded, anyLoading } = useModelSources(open, activeSource, profiles);
  // A reload of the managed catalog, for the private-chat "couldn't check" retry
  // (the hook loads once per open and has no refetch). Overlays the hook's list.
  const [managedReload, setManagedReload] = useState<SourceState | null>(null);
  const [retrying, setRetrying] = useState(false);
  const bySource = useMemo(
    () => (managedReload ? { ...loaded, [MANAGED_SOURCE]: managedReload } : loaded),
    [loaded, managedReload],
  );
  const retryManaged = useCallback(async () => {
    setRetrying(true);
    try {
      const data = await apiGet(connectionModelsApi(MANAGED_SOURCE), ModelsResponseSchema);
      setManagedReload({ models: data.models ?? [], loading: false, error: false });
    } catch {
      // Still unknown: the rows keep their "couldn't check" line and the retry.
    } finally {
      setRetrying(false);
    }
  }, []);

  // A mouse/trackpad user gets the command palette: the search is focused on
  // open and the arrow-key highlight is drawn. On touch, focusing the search
  // would raise the keyboard over half the list before the user asked to type,
  // and a highlighted first row reads as a second selection (M-22).
  const finePointer = !useCoarsePointer();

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
  // Escape · scroll lock · focus trap are the Modal's. A mid-switch dialog must
  // not vanish, so every close path (Escape, backdrop, swipe, ✕) is ignored while
  // a switch is in flight.
  const close = () => {
    if (!busy) onClose();
  };

  const sections = useMemo<Section[]>(
    () => buildSections({ query, bySource, favorites, recents: initialRecents, profiles, privateChat }),
    [query, bySource, favorites, initialRecents, profiles, privateChat]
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
      // Enter on a highlighted unavailable row must not switch to it either.
      if (row.unavailableReason) return;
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

  let rowIndex = -1;

  return (
    <Modal
      open={open}
      onClose={close}
      title="Switch model"
      className="sm:max-w-lg"
      footer={
        // Reads as a CONTROL, not card padding: a full-width row with a chevron.
        <Link
          href={CONNECTION_PATH}
          className="-mx-5 -my-3 flex flex-1 items-center justify-between px-5 py-3 text-sm text-foreground/80 hover:bg-accent hover:text-foreground pointer-coarse:min-h-12"
        >
          <span>Manage connections</span>
          <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden />
        </Link>
      }
    >
      {/* Full-bleed inside the Modal body (it pads px-5 py-4): the search stays
          pinned while the rows scroll under it. */}
      <div className="-mx-5 -my-4" onKeyDown={onListKeyDown}>
        <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-card px-5">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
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
            // The dialog chrome lands initial focus here — with a mouse only.
            data-autofocus={finePointer ? "" : undefined}
            className="h-12 w-full bg-transparent text-base outline-hidden sm:text-sm placeholder:text-muted-foreground"
          />
        </div>

        <div className="pb-1 pt-2">
          {flatRows.length === 0 ? (
            query.trim() ? (
              <p className="px-5 py-8 text-center text-sm text-muted-foreground">
                No models match “{query.trim()}”.
              </p>
            ) : anyLoading ? (
              <p className="px-5 py-8 text-center text-sm text-muted-foreground">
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
            sections.map((section) => {
              // A section that IS one provider ("Char — managed", a BYOK
              // provider's own list) names it in its header — a chip on every
              // row only repeats it and squeezes the model name on a phone.
              const showProvider = section.key !== "char" && !section.key.startsWith("src:");
              return (
                <div key={section.key} className="py-1">
                  <div className="flex items-center justify-between px-5 py-1">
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
                        highlighted={finePointer && idx === clampedHighlight}
                        favorite={fav}
                        showProvider={showProvider}
                        onSelect={() => selectRow(row)}
                        onHover={() => setHighlight(idx)}
                        onToggleFavorite={() => toggleFavorite({ source: row.source, model: row.model })}
                        onRetry={row.unavailableReason && row.retryable ? () => void retryManaged() : undefined}
                        retrying={retrying}
                      />
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
      </div>
    </Modal>
  );
}

function PickerRow({
  row,
  active,
  highlighted,
  favorite,
  showProvider,
  onSelect,
  onHover,
  onToggleFavorite,
  onRetry,
  retrying,
}: {
  /** Present when the row's reason is a failed eligibility check. */
  onRetry?: () => void;
  retrying: boolean;
  row: Row;
  active: boolean;
  highlighted: boolean;
  favorite: boolean;
  showProvider: boolean;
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
        "flex items-center gap-2 px-5 py-2 pointer-coarse:py-1",
        highlighted && "bg-accent",
        active && !highlighted && "bg-accent/50"
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-disabled={row.unavailableReason ? true : undefined}
        // 44px rows on touch (the row's padding gives way to the target).
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2 text-left pointer-coarse:min-h-11",
          row.unavailableReason && "cursor-not-allowed opacity-60",
        )}
      >
        <Check className={cn("h-4 w-4 shrink-0", active ? "opacity-100 text-primary" : "opacity-0")} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">{row.name}</span>
          {row.unavailableReason ? (
            <span className="block text-[11px] text-muted-foreground">{row.unavailableReason}</span>
          ) : null}
        </span>
        {row.kind === "model" && row.version ? (
          <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
            {row.version}
          </span>
        ) : null}
        {showProvider ? (
          <span className="shrink-0 rounded-full border border-primary/20 bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
            {providerLabel}
          </span>
        ) : null}
      </button>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="shrink-0 rounded-md border px-2 py-1 text-xs font-medium hover:bg-background disabled:opacity-50 pointer-coarse:min-h-11"
        >
          {retrying ? "Retrying…" : "Retry"}
        </button>
      ) : null}
      <button
        type="button"
        onClick={onToggleFavorite}
        aria-label={favorite ? "Unpin from favorites" : "Pin to favorites"}
        // A 24px star beside a full-width row was a mis-tap waiting to happen:
        // 44px on touch, flush to the row's right edge.
        className="flex shrink-0 items-center justify-center rounded p-1 text-muted-foreground hover:bg-background hover:text-primary pointer-coarse:-mr-3 pointer-coarse:size-11"
      >
        <Star className={cn("h-4 w-4", favorite && "fill-primary text-primary")} aria-hidden />
      </button>
    </div>
  );
}
