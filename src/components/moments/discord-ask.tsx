"use client";

import { DiscordIcon } from "@/components/brand-icons";
import { track } from "@/lib/analytics/analytics-client";
import { stampMoment } from "@/lib/moments/stamp";
import { ASK_TOAST_MS, showMoment } from "./moments-store";

// NEXT_PUBLIC_ vars are inlined at build time — static property access only.
const INVITE_URL = process.env.NEXT_PUBLIC_DISCORD_INVITE_URL;

/**
 * The Discord ask (docs/features/discord-growth.md §2.4) — a CARD in the
 * attention slot, never a modal: no backdrop, no focus trap. It leaves by
 * itself after `ASK_TOAST_MS` (paused while hovered or focused, like any card
 * with a control), on navigation, or on a tap — all three count as UNANSWERED,
 * so the server's 7-day re-show / max-two policy is untouched: a timer
 * dismissal stamps nothing beyond the "shown" written when it showed. It obeys
 * every hold rule (focused routes, the consent gate, a focused text field, the
 * settle time, a toast shown on this pathname). WHETHER it
 * is due is the server's call (`GET /api/moments` → `pendingMoments`, see
 * `docs/features/celebrations.md` §Server-owned moments); `<Moments/>` queues
 * it when the server lists it, and the card reports its fate back: "shown" when
 * it actually SHOWS (never when queued), "dismissed" on No thanks, "clicked" on
 * Join. The PostHog event names are the modal's (history stays comparable) with
 * `surface: "card"`.
 */
export function requestDiscordAsk(): void {
  if (!INVITE_URL) return;
  showMoment({
    key: "ask:discord", // the slot's dedup key (a namespace, like `achievement:<key>`)
    kind: "ask",
    priority: "ask",
    icon: <DiscordIcon className="size-6 text-discord-brand" />,
    title: "Your story has company",
    body: "Char's Discord is where people share what they make and help each other out.",
    ms: ASK_TOAST_MS,
    onShow: () => {
      stampMoment("discord_ask", "shown");
      track("discord_modal_shown", { surface: "card" });
    },
    onDismiss: (reason) => {
      if (reason === "navigation" || reason === "tap" || reason === "timer")
        track("discord_modal_dismissed", { method: reason, surface: "card" });
    },
    actions: {
      primary: {
        label: "Join Discord",
        href: INVITE_URL,
        className: "bg-discord-brand text-white hover:bg-discord-brand-hover",
        onSelect: () => {
          stampMoment("discord_ask", "clicked");
          track("discord_modal_joined", { source: "modal", surface: "card" });
        },
      },
      secondary: {
        label: "No thanks",
        onSelect: () => {
          stampMoment("discord_ask", "dismissed");
          track("discord_modal_dismissed", { method: "button", surface: "card" });
        },
      },
    },
  });
}
