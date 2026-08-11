"use client";

// FROM THE COMMUNITY (studio slice 4): the browse modal, the studio-home
// shelf, and the shared pick→clone→land hook. Picking a generable community
// character SILENTLY CLONES it into the viewer's library (the Discover
// tap-to-chat pattern — POST /api/characters/[publicId]/clone, idempotent)
// and routes to the clone's studio; generation stays rooted in an owned
// lineage, so nothing here touches the ownership model.
//
// Rule 13 discriminant, decided server-side (load-studio): `community === null`
// = the read FAILED (the modal says so), `[]` = genuinely nobody opted in yet.
// The shelf hides for both — an inline shelf can't explain itself, the modal
// can and does.

import * as React from "react";
import { useRouter } from "next/navigation";
import { z } from "zod";
import { ApiError, apiSend } from "@/lib/api-client";
import { studioUrl } from "@/lib/app-urls";
import { hasTagKey, popularTags } from "@/lib/community/tags";
import { tagKey } from "@/lib/community/types";
import { Modal } from "@/components/ui/modal";
import { cn } from "@/lib/utils";
import type { StudioCommunityCharacter } from "@/lib/studio/studio-schema";

// Rule 4: the clone response is parsed, never `as`-trusted. `shortId` nullable
// because a legacy lineage can lack one — and studioUrl MUST get a short id,
// never a UUID (app-urls contract), so null is an error here, not a fallback.
const CloneResponseSchema = z.object({
  lineageId: z.string(),
  shortId: z.string().nullable(),
});

const TAG_CHIP_LIMIT = 6;
const SHELF_CAP = 6;

/**
 * Pick → clone → land, shared by the picker's community rows, the home shelf,
 * and the browse modal grid. One clone in flight at a time (`busyId` keys the
 * spinner AND makes sibling cards inert); the AbortController lives in a ref
 * and is torn down on unmount so a slow clone can't resolve into a dead tree.
 */
export function useCloneAndGo() {
  const router = useRouter();
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  const pick = React.useCallback(
    async (publicId: string) => {
      if (busyId !== null) return; // one clone in flight; the cards are disabled too
      setBusyId(publicId);
      setError(null);
      const ctrl = new AbortController();
      ctrlRef.current = ctrl;
      try {
        const res = await apiSend(
          "POST",
          `/api/characters/${encodeURIComponent(publicId)}/clone`,
          undefined,
          CloneResponseSchema,
          { signal: ctrl.signal },
        );
        if (!res.shortId) {
          setError("Couldn’t open that character — try again.");
          setBusyId(null);
          return;
        }
        // No setBusyId(null) on success — the navigation unmounts this surface.
        router.push(studioUrl(res.shortId));
      } catch (err) {
        if (ctrl.signal.aborted) return;
        setError(
          err instanceof ApiError && err.message
            ? err.message
            : "Couldn’t open that character — try again.",
        );
        setBusyId(null);
      }
    },
    [busyId, router],
  );

  return { pick, busyId, error };
}

/** One avatar card. A `button` (the pick clones, it doesn't navigate a href);
 *  siblings go inert while any clone is in flight. */
function CommunityCard({
  character,
  busy,
  inert,
  onPick,
}: {
  character: StudioCommunityCharacter;
  busy: boolean;
  inert: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      disabled={inert}
      aria-busy={busy}
      className={cn(
        "flex min-h-11 flex-col gap-2 rounded-xl border bg-card p-2.5 text-left transition-colors",
        "hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
        inert && !busy && "opacity-50",
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- public-avatar route */}
      <img
        src={character.avatarPath}
        alt=""
        className="aspect-[3/4] w-full rounded-lg border object-cover"
      />
      <span className="flex w-full min-w-0 items-center gap-1.5 text-sm font-semibold">
        <span className="min-w-0 truncate">{character.name}</span>
        {busy ? (
          <span className="shrink-0 text-xs font-normal text-muted-foreground">Opening…</span>
        ) : null}
      </span>
    </button>
  );
}

function Chip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  // The discover-toolbar chip language: pill, primary tint when active.
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "shrink-0 rounded-full border px-3 py-1 text-xs transition-colors",
        active
          ? "border-primary/60 bg-primary/20 text-primary"
          : "border-border text-muted-foreground hover:bg-accent/50 hover:text-foreground",
      )}
    >
      {label}
    </button>
  );
}

/**
 * The browse-all overlay: auto-focused search, All / Mine · n / popular-tag
 * chips, and a popularity-ranked grid (the array arrives pre-ranked — this
 * component filters, never re-sorts). Full-screen-ish sheet below `sm` via the
 * Modal primitive's built-in bottom-sheet shape.
 */
export function StudioCommunityBrowseModal(props: {
  open: boolean;
  onClose: () => void;
  community: StudioCommunityCharacter[] | null;
}) {
  // Mount-per-activation (the CharacterPublishFlow pattern): state is fresh
  // every time the modal opens — no reset-in-effect needed.
  if (!props.open) return null;
  return <BrowseBody onClose={props.onClose} community={props.community} />;
}

function BrowseBody({
  onClose,
  community,
}: {
  onClose: () => void;
  community: StudioCommunityCharacter[] | null;
}) {
  const [query, setQuery] = React.useState("");
  const [chip, setChip] = React.useState<string>("all");
  const { pick, busyId, error } = useCloneAndGo();

  const items = community ?? [];
  const mineCount = items.reduce((n, c) => n + (c.isMine ? 1 : 0), 0);
  const tagLabels = popularTags(items, TAG_CHIP_LIMIT);
  const needle = query.trim().toLowerCase();
  const filtered = items.filter((c) => {
    if (chip === "mine" && !c.isMine) return false;
    if (chip !== "all" && chip !== "mine" && !hasTagKey(c, chip)) return false;
    if (!needle) return true;
    return (
      c.name.toLowerCase().includes(needle) ||
      c.tags.some((t) => t.toLowerCase().includes(needle))
    );
  });

  return (
    <Modal open onClose={onClose} title="Community characters" className="sm:max-w-2xl">
      {community === null ? (
        // Failed load ≠ empty (rule 13): say it broke, don't pretend nobody
        // opted in.
        <p role="alert" className="py-6 text-center text-sm text-muted-foreground">
          Couldn&rsquo;t load community characters — try again in a moment.
        </p>
      ) : items.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          No community characters allow image generation yet. Creators opt in when
          publishing — check back soon.
        </p>
      ) : (
        <div className="space-y-3">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search community characters…"
            aria-label="Search community characters"
            spellCheck={false}
            // The dialog chrome lands initial focus here (auto-focused search).
            data-autofocus
            className="min-h-10 w-full rounded-md border bg-background px-3 text-[13px]"
          />
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
            <Chip label="All" active={chip === "all"} onClick={() => setChip("all")} />
            {mineCount > 0 ? (
              <Chip
                label={`Mine · ${mineCount}`}
                active={chip === "mine"}
                onClick={() => setChip("mine")}
              />
            ) : null}
            {tagLabels.map((label) => {
              const key = tagKey(label);
              return (
                <Chip key={key} label={label} active={chip === key} onClick={() => setChip(key)} />
              );
            })}
          </div>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {filtered.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No matches.</p>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
              {filtered.map((c) => (
                <CommunityCard
                  key={c.publicId}
                  character={c}
                  busy={busyId === c.publicId}
                  inert={busyId !== null}
                  onPick={() => void pick(c.publicId)}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

/**
 * The studio-home strip. HIDES entirely when there is nothing to show — an
 * empty shelf sells nothing, and a failed read's only honest shelf rendering
 * would be that same empty shelf (the browse modal, reached from the picker,
 * is where failure explains itself).
 */
export function StudioCommunityShelf({
  community,
}: {
  community: StudioCommunityCharacter[] | null;
}) {
  const [browse, setBrowse] = React.useState(false);
  const { pick, busyId, error } = useCloneAndGo();
  if (!community || community.length === 0) return null;
  const rows = community.slice(0, SHELF_CAP);

  return (
    <section className="mt-8">
      <h2 className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        From the community
      </h2>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
        {rows.map((c) => (
          <CommunityCard
            key={c.publicId}
            character={c}
            busy={busyId === c.publicId}
            inert={busyId !== null}
            onPick={() => void pick(c.publicId)}
          />
        ))}
        <button
          type="button"
          onClick={() => setBrowse(true)}
          className="flex min-h-11 items-center justify-center rounded-xl border border-dashed p-3 text-sm font-medium text-primary transition-colors hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          Browse all →
        </button>
      </div>
      <StudioCommunityBrowseModal
        open={browse}
        onClose={() => setBrowse(false)}
        community={community}
      />
    </section>
  );
}
