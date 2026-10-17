"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { WELCOME_PARAM } from "@/lib/auth/auth-paths";
import { apiGet, apiSend } from "@/lib/api-client";
import { ACHIEVEMENTS_SEEN_API, MOMENTS_API } from "@/lib/api-urls";
import { IDEA_NEW_PATH } from "@/lib/app-urls";
import { ACHIEVEMENTS } from "@/lib/achievements/keys";
import { MomentsResponseSchema, type MomentKey } from "@/lib/moments/keys";
import { useMomentsRefetchTick } from "@/lib/moments/refetch";
import { setMomentsSignedIn } from "@/lib/moments/stamp";
import { ACHIEVEMENT_TOAST_MS, celebrate, preloadCelebrations, resetCelebrations, WELCOME_TOAST_MS } from "@/components/celebrations/celebrate";
import { WELCOME_GRANT_WAIT_MS, welcomeCreditNote } from "@/components/celebrations/welcome-credit";
import { requestDiscordAsk } from "./discord-ask";
import { MomentsHost } from "./moments-host";
import { showMoment } from "./moments-store";

/** Who queues each server-decided ask — keyed by the union, so a new key without one is a compile error. */
const ASK_REQUESTERS: Record<MomentKey, () => void> = {
  discord_ask: requestDiscordAsk,
};

/** The retired per-device Discord funnel (removed 2026-10-15): cleared once. */
const LEGACY_FUNNEL_KEYS = ["char:discord-funnel:v1", "char:discord-modal:v1"];

/**
 * THE moments mount — rendered once by AppShell, so every shell (full and rail)
 * has the one attention slot. It owns the triggers; the slot owns the order and
 * the holds (moments-store.ts). `handle` comes from the session the shell
 * already read; null for guests, which fires nothing.
 *
 * Welcome: the last onboarding step lands here with `?welcome=1`. Fire once,
 * then strip the flag with `history.replaceState` (not router.replace — no
 * re-render, no refetch), so a reload or a shared link never fires again. A link
 * to the page the user is already on is not offered.
 *
 * Everything else: once per pathname change (no timer, no socket) — and once
 * more whenever a client success path calls `refetchMoments()`
 * (`lib/moments/refetch.ts`: an achievement earned on a page the user stays on
 * would otherwise ride the next navigation; decision 5) — a signed-in
 * shell makes ONE request, `GET /api/moments`, and gets back the user's
 * achievement rows AND the asks the server says are pending
 * (docs/features/celebrations.md §Server-owned moments). Unseen achievements
 * are queued as toasts — ONE burst, and each marked seen, when it SHOWS — so a
 * reload never re-fires and a held toast is never lost. Each pending ask is queued through its requester on a
 * FULL shell only (a rail surface owns its viewport); the store dedups by key,
 * and the card reports "shown" back when it actually shows. The client never
 * computes eligibility. Scoped by the session on the server; aborted on
 * unmount (rule 12).
 */
export function Moments({ handle, variant }: { handle: string | null; variant: "full" | "rail" }) {
  const pathname = usePathname();
  // Bumped by `refetchMoments()`: a dependency of the GET effect below, so the
  // SAME effect (abort, parse, queueing) runs again — never a second fetch path.
  const refetchTick = useMomentsRefetchTick();

  useEffect(() => {
    setMomentsSignedIn(handle !== null);
  }, [handle]);

  useEffect(() => {
    try {
      for (const key of LEGACY_FUNNEL_KEYS) window.localStorage.removeItem(key);
    } catch {
      /* storage denied — nothing to clear */
    }
  }, []);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get(WELCOME_PARAM) !== "1") return;
    url.searchParams.delete(WELCOME_PARAM);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    if (!handle) return;
    preloadCelebrations(); // the card waits on the credit read; the paper's chunk loads meanwhile
    const links = [
      { href: "/", label: "Discover characters" },
      { href: IDEA_NEW_PATH, label: "Create your own" },
    ].filter((link) => link.href !== url.pathname);
    // Not aborted on unmount: the param is already stripped, so a dev StrictMode
    // remount (or a fast shell swap) would lose the welcome for good. The slot
    // is a module store, not component state — nothing lands in a dead tree.
    welcomeCreditNote(AbortSignal.timeout(WELCOME_GRANT_WAIT_MS))
      .catch(() => undefined) // no note beats no welcome
      .then((note) => {
        showMoment({
          key: "welcome",
          kind: "toast",
          priority: "welcome",
          // Title + credit note + links, no body (decision 1, 2026-10-15): the
          // title already makes the promise, and the card sits on the first
          // Discover card's name and chat pill for as long as it is up.
          // The handle trails: leading with "Hey @handle" left "Hey" alone on line 1
          // at 360 with a long handle (Session 8).
          title: `Your fantasy starts here, @${handle}`,
          icon: "🎉",
          note,
          links: links.length > 0 ? links : undefined,
          ms: WELCOME_TOAST_MS,
          // The paper falls WITH the card, never before it: the slot may hold
          // the card (a focused landing, the consent gate, a slow credit read),
          // and paper over an 18+ consent form or a character sheet with no
          // message in sight is the thing a stranger remembers (Session 5).
          onShow: () => celebrate("welcome"),
        });
      });
  }, [handle]);

  useEffect(() => {
    if (!handle) return;
    const ctrl = new AbortController();
    apiGet(MOMENTS_API, MomentsResponseSchema, { signal: ctrl.signal })
      .then(({ achievements, asks }) => {
        if (ctrl.signal.aborted) return;
        // Toasts are queued BEFORE the asks: `showMoment` evaluates at once,
        // and priority only orders what is QUEUED — an ask queued first on a
        // settled page takes the slot and the toast waits behind it, with no
        // timer, until the user answers (seen under a slow GET, Session 5).
        achievements
          .filter((a) => a.seenAt === null)
          .forEach(({ key }, i) => {
            const { title, body, icon } = ACHIEVEMENTS[key];
            showMoment({
              key: `achievement:${key}`,
              kind: "toast",
              priority: "achievement",
              title,
              body,
              icon,
              ms: ACHIEVEMENT_TOAST_MS,
              // Seen means SEEN: the burst and the seen stamp both fire when the
              // toast shows, not when the row arrives. A toast held on a focused
              // page (the character page the room's Back lands on) used to burst
              // there with no message and be stamped seen — a reload on that
              // page lost it for good. One burst for a batch; the store dedups
              // by key, so the next page's GET cannot queue it twice (ponytail:
              // a navigation inside the stamp's round trip could; not seen).
              onShow: () => {
                if (i === 0) celebrate("achievement");
                void apiSend("POST", ACHIEVEMENTS_SEEN_API, { keys: [key] }).catch(() => undefined);
              },
            });
          });
        if (variant === "full") for (const { key } of asks) ASK_REQUESTERS[key]();
      })
      .catch(() => {
        /* a celebration is never an error surface; the next page retries */
      });
    return () => ctrl.abort();
  }, [handle, variant, pathname, refetchTick]);

  // Stop the stream and clear the paper if the shell unmounts mid-celebration.
  useEffect(() => () => resetCelebrations(), []);

  return <MomentsHost />;
}
