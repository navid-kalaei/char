"use client";

// "Your ideas" — the shelf, now a page of its own (/ideas): every
// idea the user has typed, newest first, each with its rollups and two doors —
// the idea (nominees) and its cast. Moved here from Spark so the URL tree is
// hackable top to bottom; Spark keeps a link.

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { IDEA_NEW_PATH, creatorIdeaCastUrl, creatorIdeaUrl } from "@/lib/app-urls";
import {
  creatorIdeaListWireSchema,
  type CreatorIdeaWire,
} from "@/lib/characters/creator-schema";
import {
  CREATOR_IDEAS_KEY,
  CreatorNoticeView,
  Price,
  creatorNotice,
  dealIdea,
  type CreatorNotice,
} from "./creator-states";

/** Same live-update cadence as every creator surface. */
const POLL_MS = 3_000;
/** `draft` means "building" OR "abandoned" (slice 1's contract), so a poll
 *  keyed on it alone would spin forever on a dead build. Bound it to a window
 *  after arrival: a live build moves within that, an abandoned one never will. */
const BUILD_TAIL_MS = 3 * 60_000;

export function IdeasIndex() {
  const router = useRouter();
  const [busyRef, setBusyRef] = useState<string | null>(null);
  const [notice, setNotice] = useState<CreatorNotice | null>(null);

  const mountedAt = useRef(0);
  useEffect(() => {
    mountedAt.current = Date.now();
  }, []);
  // Rule 12: every request this screen starts dies with it.
  const aborts = useRef(new Set<AbortController>());
  useEffect(() => {
    const set = aborts.current;
    return () => set.forEach((c) => c.abort());
  }, []);

  const { data, error, mutate } = useApiQuery(CREATOR_IDEAS_KEY, creatorIdeaListWireSchema, {
    revalidateOnFocus: false,
    refreshInterval: (latest) => {
      const ideas = latest?.ideas ?? [];
      if (ideas.some((i) => i.dealing)) return POLL_MS;
      // `buildingCount`, never a DRAFT tally: a stalled build is DRAFT forever
      // and polling for it never ends (fix 2026-09-07).
      const building = ideas.some((i) => i.buildingCount > 0);
      return building && Date.now() - mountedAt.current < BUILD_TAIL_MS ? POLL_MS : 0;
    },
  });

  const dealMicro =
    data?.estimate != null ? data.estimate.priceMicro * data.estimate.cap : null;

  /** "＋ more" straight off a row — deal a hand and open the idea. A deal
   *  already in flight (409) is a SUCCESS: cards are on their way. */
  const dealMore = useCallback(
    async (idea: CreatorIdeaWire) => {
      if (busyRef !== null) return;
      setBusyRef(idea.ref);
      setNotice(null);
      const controller = new AbortController();
      aborts.current.add(controller);
      try {
        if (!idea.dealing) await dealIdea(idea.ref, controller.signal);
        void mutate();
        router.push(creatorIdeaUrl(idea.ref));
      } catch (err) {
        setNotice(
          creatorNotice(err, {
            count: 1,
            priceMicro: data?.estimate.priceMicro ?? 0,
            noun: "suggestion",
          }),
        );
      } finally {
        aborts.current.delete(controller);
        setBusyRef(null);
      }
    },
    [busyRef, data?.estimate.priceMicro, mutate, router],
  );

  // "Couldn't load" is its own state, never "you have no ideas" (rule 13).
  if (!data) {
    return error ? (
      <p role="status" className="font-mono text-[10.5px] text-muted-foreground">
        Couldn’t load your ideas — they’re still there. Reload to try again.
      </p>
    ) : (
      <p className="text-sm text-muted-foreground">Loading…</p>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-bold tracking-tight">Your ideas</h1>
          <span className="font-mono text-[11px] text-muted-foreground">
            every sentence you’ve typed, newest first — an idea is a shelf you can grow
            forever
          </span>
        </div>
        <Link
          href={IDEA_NEW_PATH}
          className="shrink-0 rounded-lg border bg-card px-3 py-1.5 text-[11.5px] transition-colors hover:bg-accent pointer-coarse:min-h-11"
        >
          ＋ new idea
        </Link>
      </div>

      {data.ideas.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No ideas yet —{" "}
          <Link href={IDEA_NEW_PATH} className="text-primary hover:underline">
            type your first one
          </Link>
          .
        </p>
      ) : (
        <div className="flex flex-col gap-2.5">
          {data.ideas.map((idea) => {
            const { buildingCount: building, stalledCount: stalled, readyCount: ready } = idea;
            return (
              <div
                key={idea.ref}
                className="flex flex-wrap items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5"
              >
                <CastAvatars paths={idea.castAvatars} />
                <Link
                  href={creatorIdeaUrl(idea.ref)}
                  className="min-w-40 flex-1 text-[12.5px] text-foreground/85 hover:text-foreground"
                >
                  {idea.text ? (
                    <>“{idea.text}”</>
                  ) : (
                    <span className="italic text-muted-foreground">
                      pure inspiration — no words
                    </span>
                  )}
                </Link>
                {idea.dealing ? (
                  <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-warning">
                    ⏳ dealing
                  </span>
                ) : null}
                {building > 0 ? (
                  <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-warning">
                    ⏳ {building} building
                  </span>
                ) : null}
                {stalled > 0 ? (
                  <Link
                    href={creatorIdeaCastUrl(idea.ref)}
                    className="shrink-0 whitespace-nowrap font-mono text-[10px] text-destructive underline decoration-border underline-offset-[3px]"
                  >
                    ⚠ {stalled} stalled · retry
                  </Link>
                ) : null}
                <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-muted-foreground">
                  ✓ {ready} · cast {idea.castCount}
                </span>
                <Link
                  href={creatorIdeaCastUrl(idea.ref)}
                  className="shrink-0 rounded-lg border bg-card px-3 py-1.5 text-[11.5px] transition-colors hover:bg-accent pointer-coarse:min-h-11"
                >
                  open cast
                </Link>
                <button
                  type="button"
                  disabled={busyRef !== null}
                  onClick={() => void dealMore(idea)}
                  className="shrink-0 whitespace-nowrap rounded-lg border bg-card px-3 py-1.5 text-[11.5px] transition-colors hover:bg-accent disabled:opacity-50 pointer-coarse:min-h-11"
                >
                  {busyRef === idea.ref ? (
                    "dealing…"
                  ) : dealMicro == null ? (
                    "＋ more"
                  ) : (
                    <>
                      ＋ more · est. <Price micro={dealMicro} />
                    </>
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {notice ? (
        <CreatorNoticeView
          notice={notice}
          onRetry={() => setNotice(null)}
          onDismiss={() => setNotice(null)}
        />
      ) : null}
    </div>
  );
}

/** The row's stacked cast thumbnails (first three). A member whose portrait is
 *  still rendering contributes a null, so the strip and the count agree.
 *  Takes ready-made `/api/avatars/<cardId>` paths from the wire — see
 *  `castAvatars` in creator-schema for why these are not hashes. */
function CastAvatars({ paths }: { paths: (string | null)[] }) {
  if (!paths.length) return null;
  return (
    <span className="flex shrink-0 -space-x-2.5">
      {paths.map((path, i) =>
        path ? (
          // eslint-disable-next-line @next/next/no-img-element -- /api/avatars/<cardId> is a withUser-gated route
          <img
            key={`${i}-${path}`}
            src={path}
            alt=""
            className="size-[26px] rounded-full border-[1.5px] border-card object-cover"
          />
        ) : (
          <span
            key={`pending-${i}`}
            aria-hidden
            className="size-[26px] rounded-full border-[1.5px] border-card bg-muted"
          />
        ),
      )}
    </span>
  );
}
