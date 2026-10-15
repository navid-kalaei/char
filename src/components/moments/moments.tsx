"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { WELCOME_PARAM } from "@/lib/auth/auth-paths";
import { apiGet, apiSend } from "@/lib/api-client";
import { ACHIEVEMENTS_API, ACHIEVEMENTS_SEEN_API } from "@/lib/api-urls";
import { IDEA_NEW_PATH } from "@/lib/app-urls";
import { ACHIEVEMENTS, AchievementsResponseSchema } from "@/lib/achievements/keys";
import { ACHIEVEMENT_TOAST_MS, celebrate, resetCelebrations, WELCOME_TOAST_MS } from "@/components/celebrations/celebrate";
import { WELCOME_GRANT_WAIT_MS, welcomeCreditNote } from "@/components/celebrations/welcome-credit";
import { requestDiscordAsk } from "./discord-ask";
import { MomentsHost } from "./moments-host";
import { showMoment } from "./moments-store";

/**
 * THE moments mount — rendered once by AppShell, so every shell (full and rail)
 * has the one attention slot. It owns the three triggers; the slot owns the
 * order and the holds (moments-store.ts). `handle` comes from the session the
 * shell already read; null for guests, which fires nothing.
 *
 * Welcome: the last onboarding step lands here with `?welcome=1`. Fire once,
 * then strip the flag with `history.replaceState` (not router.replace — no
 * re-render, no refetch), so a reload or a shared link never fires again. A link
 * to the page the user is already on is not offered.
 *
 * Achievements: once per pathname change (no timer, no socket) a signed-in
 * shell fetches the user's rows, celebrates each unseen one — ONE burst, one
 * queued toast per achievement — and marks them seen, so a reload never
 * re-fires. Scoped by the session on the server; aborted on unmount (rule 12).
 *
 * Discord: once per pathname on a FULL, signed-in shell the funnel is asked
 * whether the ask is due; if so it enters the queue as an ask and waits its turn.
 */
export function Moments({ handle, variant }: { handle: string | null; variant: "full" | "rail" }) {
  const pathname = usePathname();

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get(WELCOME_PARAM) !== "1") return;
    url.searchParams.delete(WELCOME_PARAM);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    if (!handle) return;
    celebrate("welcome");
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
          title: `Hey @${handle} — your fantasy starts here`,
          body: "Be whoever you want. Talk to whoever you want.",
          icon: "🎉",
          note,
          links: links.length > 0 ? links : undefined,
          ms: WELCOME_TOAST_MS,
        });
      });
  }, [handle]);

  useEffect(() => {
    if (!handle) return;
    const ctrl = new AbortController();
    apiGet(ACHIEVEMENTS_API, AchievementsResponseSchema, { signal: ctrl.signal })
      .then(({ achievements }) => {
        if (ctrl.signal.aborted) return;
        const unseen = achievements.filter((a) => a.seenAt === null);
        if (unseen.length === 0) return;
        celebrate("achievement");
        for (const { key } of unseen) {
          const { title, body, icon } = ACHIEVEMENTS[key];
          showMoment({ key: `achievement:${key}`, kind: "toast", priority: "achievement", title, body, icon, ms: ACHIEVEMENT_TOAST_MS });
        }
        // The toast is already queued; the stamp is what stops a re-fire on
        // the next page. Not aborted on unmount on purpose — a navigation
        // mid-request must not re-celebrate on arrival.
        return apiSend("POST", ACHIEVEMENTS_SEEN_API, { keys: unseen.map((a) => a.key) });
      })
      .catch(() => {
        /* a celebration is never an error surface; the next page retries */
      });
    return () => ctrl.abort();
  }, [handle, pathname]);

  useEffect(() => {
    // Full chrome only: a rail surface owns its viewport. Signed-in only: the
    // ask is a member-growth ask, never a visitor's first page. Re-asked per
    // pathname so a due ask lands on the next calm page; the store dedups by key.
    if (!handle || variant !== "full") return;
    requestDiscordAsk();
  }, [handle, variant, pathname]);

  // Stop the stream and clear the paper if the shell unmounts mid-celebration.
  useEffect(() => () => resetCelebrations(), []);

  return <MomentsHost />;
}
