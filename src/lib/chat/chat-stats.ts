// Denormalized chat stats (Postgres as source of truth for the admin).
//
// chatCount/messageCount are mirrored onto the user row so the admin list can
// sort + paginate by them in SQL without touching the chat tree. The chat rows
// remain the source of truth for content; these columns are a derived projection
// kept fresh on every write (and re-buildable via the backfill script).
//
// NOTE: this module imports `listAllChatsForExport` from ./chats, and ./chats
// imports `scheduleStatsRefresh` from here — a deliberate, runtime-safe import
// cycle. Neither binding is touched at module-evaluation time (both are used
// only inside function bodies that run later), so the live ES-module bindings
// resolve cleanly.

import { eq } from "drizzle-orm";
import { db } from "@/db/index";
// `user` is Better-Auth-owned (excluded from the schema barrel) but still has a
// typed handle for the query builder.
import { user } from "@/db/schema/auth";
import { listAllChatsForExport } from "@/lib/chat/chats";
import { errMessage, sweepMap } from "@/lib/utils";

/** Compute a user's visible chat + message totals straight from the chat tree. */
async function computeUserChatStats(
  userId: string
): Promise<{ chatCount: number; messageCount: number }> {
  const chats = await listAllChatsForExport(userId);
  let chatCount = 0;
  let messageCount = 0;
  for (const c of chats) {
    if (c.deleted) continue; // match the count the user themselves sees
    chatCount++;
    messageCount += c.messages.length;
  }
  return { chatCount, messageCount };
}

/** Recompute and persist a user's stats onto their user row. */
async function refreshUserChatStats(userId: string): Promise<void> {
  const { chatCount, messageCount } = await computeUserChatStats(userId);
  await db.update(user).set({ chatCount, messageCount }).where(eq(user.id, userId));
}

// Fire-and-forget, throttled refresh so a burst of writes (streaming a reply,
// cycling swipes) collapses to at most one recompute per window, with a
// trailing run so the final state is always captured. Never awaited by callers
// — stale-by-seconds admin counts are fine; a failed refresh just retries on
// the next write (and the backfill script fixes any drift).
const STATS_THROTTLE_MS = 4000;
const statsState = new Map<string, { last: number; timer: NodeJS.Timeout | null }>();

function runStatsRefresh(userId: string): void {
  void refreshUserChatStats(userId).catch((err) =>
    console.warn("[chat-stats] refresh failed", userId, errMessage(err))
  );
}

export function scheduleStatsRefresh(userId: string): void {
  const now = Date.now();
  // Keep the throttle map from growing without bound on a long-lived process.
  // Entries with a pending trailing timer must survive — its callback re-reads
  // the map by key.
  sweepMap(statsState, 5000, (s) => !s.timer && now - s.last > STATS_THROTTLE_MS);
  const st = statsState.get(userId) ?? { last: 0, timer: null };
  if (now - st.last >= STATS_THROTTLE_MS) {
    st.last = now;
    statsState.set(userId, st);
    runStatsRefresh(userId);
  } else if (!st.timer) {
    // Within the cooldown — schedule one trailing run at the window's end.
    st.timer = setTimeout(() => {
      const s = statsState.get(userId);
      if (s) {
        s.timer = null;
        s.last = Date.now();
      }
      runStatsRefresh(userId);
    }, STATS_THROTTLE_MS - (now - st.last));
    st.timer.unref?.(); // don't keep the process alive for a stats write
    statsState.set(userId, st);
  }
  // else: a trailing run is already pending and will cover this write too.
}
