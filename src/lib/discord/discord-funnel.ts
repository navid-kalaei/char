import { z } from "zod";
import { MS_PER_DAY } from "@/lib/now";

// Client-side state + gating for the Discord invite modal funnel
// (docs/features/discord-growth.md). Single source of truth shared by the modal
// and every Discord invite surface.
//
// We can't detect a real Discord join, so any click on an invite link (modal,
// nudge, nav, footer, showcase) is treated as "probably joined" and pauses
// modal re-asks for CLICK_COOLDOWN_DAYS. Re-asks are otherwise gated by BOTH an
// engagement threshold (messages sent since the last ask) and a long between-ask
// cooldown, so even a heavy user sees the modal rarely. The modal is mounted in
// the (app) shell only — never on /chat/[id] — so re-asks land when the user is
// done chatting, never mid-conversation.

// NEXT_PUBLIC_ vars are inlined at build time — static property access only.
const INVITE_URL = process.env.NEXT_PUBLIC_DISCORD_INVITE_URL;

const STATE_KEY = "char:discord-funnel:v1";
// The legacy show-once flag (bare ISO timestamp). Migrated into FunnelState on
// first read so existing users aren't immediately re-popped.
const LEGACY_SEEN_KEY = "char:discord-modal:v1";

// Only the click cooldown is env-configurable (per product ask). The other two
// are named constants — easy to promote to env later.
const CLICK_COOLDOWN_DAYS = parsePositiveNumber(
  process.env.NEXT_PUBLIC_DISCORD_CLICK_COOLDOWN_DAYS,
  3
);
const RE_ASK_MESSAGE_THRESHOLD = 8;
const SHOW_COOLDOWN_DAYS = 14;


export type ModalTrigger = "first_visit" | "re_ask";

type FunnelState = {
  v: 1;
  firstVisitDone: boolean;
  totalShown: number;
  lastShownAt: string | null; // ISO
  lastClickedAt: string | null; // ISO — ANY discord invite click, any surface
  msgsSinceLastShown: number;
};

// Tolerant shape for the persisted blob (Item 21): all fields optional (we merge
// over defaults), but each type-checked so a corrupt/garbage localStorage value
// (hand-edited, half-written, or a shape from a future version) is rejected and we
// fall through to the legacy-migration / defaults path instead of trusting a bare
// `as Partial<FunnelState>` cast. `.loose()` keeps unknown keys harmless.
const FunnelStateSchema = z
  .object({
    v: z.literal(1).optional(),
    firstVisitDone: z.boolean().optional(),
    totalShown: z.number().optional(),
    lastShownAt: z.string().nullable().optional(),
    lastClickedAt: z.string().nullable().optional(),
    msgsSinceLastShown: z.number().optional(),
  })
  .loose();

function defaultState(): FunnelState {
  return {
    v: 1,
    firstVisitDone: false,
    totalShown: 0,
    lastShownAt: null,
    lastClickedAt: null,
    msgsSinceLastShown: 0,
  };
}

function parsePositiveNumber(raw: string | undefined, fallback: number): number {
  const n = raw == null ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null; // storage denied (private browsing etc.)
  }
}

/**
 * Read funnel state, merged over defaults. Migrates the legacy show-once key:
 * if the old flag exists and we have no state yet, seed `firstVisitDone` and
 * `lastShownAt` from it so an existing user falls straight into the re-ask path
 * instead of getting a fresh first-visit pop.
 */
function readState(): FunnelState {
  const ls = storage();
  if (!ls) return defaultState();

  try {
    const raw = ls.getItem(STATE_KEY);
    if (raw) {
      const parsed = FunnelStateSchema.safeParse(JSON.parse(raw));
      // Well-formed → merge over defaults. Malformed shape → fall through to the
      // legacy migration / defaults below rather than trusting garbage.
      if (parsed.success) {
        return { ...defaultState(), ...parsed.data, v: 1 };
      }
    }
  } catch {
    // fall through to legacy migration / defaults
  }

  const state = defaultState();
  try {
    const legacy = ls.getItem(LEGACY_SEEN_KEY);
    if (legacy) {
      state.firstVisitDone = true;
      state.lastShownAt = legacy;
      state.totalShown = 1;
    }
  } catch {
    // ignore
  }
  return state;
}

function writeState(patch: Partial<FunnelState>): void {
  const ls = storage();
  if (!ls) return;
  try {
    const next = { ...readState(), ...patch, v: 1 as const };
    ls.setItem(STATE_KEY, JSON.stringify(next));
  } catch {
    // ignore write failures (quota, private browsing)
  }
}

/** Record a click on any Discord invite link — starts the click cooldown. */
export function recordDiscordClick(): void {
  writeState({ lastClickedAt: new Date().toISOString() });
}

/** Engagement signal: bump the messages-sent counter since the last ask. */
export function recordMessageSent(): void {
  const ls = storage();
  if (!ls || !INVITE_URL) return; // no point counting if the funnel is off
  writeState({ msgsSinceLastShown: readState().msgsSinceLastShown + 1 });
}

/**
 * Decide whether the modal should show right now, and why. Pure read — callers
 * call `markShown()` when they actually display it.
 */
export function evaluateModal(): { show: boolean; trigger: ModalTrigger } {
  if (!INVITE_URL || !storage()) return { show: false, trigger: "first_visit" };

  const state = readState();
  const now = Date.now();

  // A recent click pauses every modal ask.
  if (state.lastClickedAt) {
    const since = now - new Date(state.lastClickedAt).getTime();
    if (since < CLICK_COOLDOWN_DAYS * MS_PER_DAY) {
      return { show: false, trigger: "re_ask" };
    }
  }

  if (!state.firstVisitDone) return { show: true, trigger: "first_visit" };

  const cooledDown =
    !state.lastShownAt ||
    now - new Date(state.lastShownAt).getTime() >= SHOW_COOLDOWN_DAYS * MS_PER_DAY;
  const engaged = state.msgsSinceLastShown >= RE_ASK_MESSAGE_THRESHOLD;

  return { show: cooledDown && engaged, trigger: "re_ask" };
}

/**
 * Mark the modal as shown — written at show time (not on dismiss) so a reload
 * mid-modal never re-pops it. Resets the engagement counter and stamps the
 * cooldown clock.
 */
export function markShown(): void {
  writeState({
    firstVisitDone: true,
    lastShownAt: new Date().toISOString(),
    msgsSinceLastShown: 0,
    totalShown: readState().totalShown + 1,
  });
}
