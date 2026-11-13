"use client";

// FROM THE COMMUNITY (studio slice 4): the browse modal and the shared
// pick→clone→land hook. Picking a generable community
// character SILENTLY CLONES it into the viewer's library (the Discover
// tap-to-chat pattern — POST /api/characters/[publicId]/clone, idempotent)
// and routes to the clone's studio; generation stays rooted in an owned
// lineage, so nothing here touches the ownership model.
//
// Rule 13: a failed read is its own state with a retry — per page, in the
// modal (a failed first page vs a failed "Show more"); the inline sections
// (the picker's, the home's) hide on a failed SSR read, because they cannot
// explain themselves and the modal / finder can.

import { goUnlockIfLocked } from "@/lib/community/locked-redirect";
import * as React from "react";
import { useRouter } from "next/navigation";
import { ApiError, apiSend } from "@/lib/api-client";
import { CharacterCloneResponseSchema } from "@/lib/validators";
import { studioUrl } from "@/lib/app-urls";
import { tagKey } from "@/lib/community/types";
import { Modal, MODAL_SEARCH } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { ShowMore } from "@/components/show-more";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { usePagedQuery } from "@/lib/hooks/use-paged-query";
import { useDebouncedValue } from "@/lib/hooks/use-url-search-state";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { StudioTile } from "@/components/studio/studio-tile";
import { blurOnEnter, cn } from "@/lib/utils";
import { SEARCH_DEBOUNCE_MS, normalizeQuery } from "@/lib/search-terms";
import { communityMeta } from "@/components/studio/studio-finder-rows";
import { StudioCommunityPageSchema, type StudioCommunityChip } from "@/lib/studio/studio-schema";
import { characterCloneApi, studioCommunityApi } from "@/lib/api-urls";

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
        // Rule 4 + rule 11: parsed with the SHARED response schema — this file
        // owning its own copy is how the a7640b825 reshape broke every studio
        // clone while Discover's caller kept working.
        const res = await apiSend(
          "POST",
          characterCloneApi(publicId),
          undefined,
          CharacterCloneResponseSchema,
          { signal: ctrl.signal },
        );
        // No setBusyId(null) on success — the navigation unmounts this surface.
        router.push(studioUrl(res.ref));
      } catch (err) {
        if (ctrl.signal.aborted) return;
        // A paid character they have not unlocked: off to its unlock dialog.
        if (goUnlockIfLocked(err)) return;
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
 * chips, and the ranked grid — ONE server request per settled query + chip
 * (`GET /api/studio/community`), paged with "Show more". The search covers
 * every opted-in live character, never the rows the page rendered with; a
 * change to the query or the chip restarts at page 0, and the rows arrive in
 * the server's rank — this component never filters or re-sorts them.
 * Full-screen-ish sheet below `sm` via the Modal primitive's built-in
 * bottom-sheet shape.
 */
export function StudioCommunityBrowseModal(props: { open: boolean; onClose: () => void }) {
  // Mount-per-activation (the CharacterPublishFlow pattern): state is fresh
  // every time the modal opens — no reset-in-effect needed.
  if (!props.open) return null;
  return <BrowseBody onClose={props.onClose} />;
}

function BrowseBody({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = React.useState("");
  const [chip, setChip] = React.useState<StudioCommunityChip>("all");
  const { pick, busyId, error } = useCloneAndGo();
  const coarse = useCoarsePointer();

  // The REQUEST is debounced, never the keystroke.
  const settledQuery = normalizeQuery(useDebouncedValue(query, SEARCH_DEBOUNCE_MS));
  const page = usePagedQuery(
    studioCommunityApi({ q: settledQuery, chip }),
    StudioCommunityPageSchema,
    { pageSize: LIST_PAGE_SIZE, keyOf: (row) => row.publicId },
  );
  // Rule 13, per page: a failed FIRST page is its own state (never "No
  // matches", never the previous filter's rows); a failed later page keeps
  // the rows and turns "Show more" into the retry.
  const failed = page.error !== undefined && (page.stale || page.rows.length === 0);
  // Page 0 carries the chip facets; they depend on neither query nor chip.
  const mineCount = page.head?.mineCount ?? 0;
  const tagLabels = page.head?.tags ?? [];
  const unfiltered = settledQuery === "" && chip === "all";

  return (
    <Modal open onClose={onClose} title="Community characters" className="sm:max-w-2xl">
      <div className="space-y-3">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search community characters…"
          aria-label="Search community characters"
          enterKeyHint="search"
          onKeyDown={blurOnEnter}
          autoComplete="off"
          spellCheck={false}
          // The dialog chrome lands initial focus here (auto-focused search)
          // — with a mouse only; on a phone the keyboard waits for a tap (M-22).
          data-autofocus={coarse ? undefined : ""}
          className={MODAL_SEARCH}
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
            const value: StudioCommunityChip = `tag:${tagKey(label)}`;
            return (
              <Chip key={value} label={label} active={chip === value} onClick={() => setChip(value)} />
            );
          })}
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {failed ? (
          <div role="alert" className="flex flex-col items-center gap-2 py-6 text-center text-sm text-muted-foreground">
            Couldn’t load community characters.
            <Button variant="outline" size="sm" onClick={page.refresh}>
              Try again
            </Button>
          </div>
        ) : page.isLoading ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>
        ) : page.rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {unfiltered
              ? "No community characters allow image generation yet. Creators opt in when publishing — check back soon."
              : "No matches."}
          </p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
              {page.rows.map((c) => (
                <StudioTile
                  key={c.publicId}
                  onClick={() => void pick(c.publicId)}
                  disabled={busyId !== null}
                  busy={busyId === c.publicId}
                  avatarPath={c.avatarPath}
                  name={c.name}
                  meta={busyId === c.publicId ? "Opening…" : communityMeta(c)}
                />
              ))}
            </div>
            <ShowMore
              shown={page.rows.length}
              total={page.total}
              onMore={page.more}
              loading={page.loadingMore}
              failed={page.error !== undefined}
            />
          </>
        )}
      </div>
    </Modal>
  );
}
