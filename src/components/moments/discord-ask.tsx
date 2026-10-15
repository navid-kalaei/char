"use client";

import { DiscordIcon } from "@/components/brand-icons";
import { track } from "@/lib/analytics/analytics-client";
import { stampMoment } from "@/lib/moments/stamp";
import { showMoment } from "./moments-store";

// NEXT_PUBLIC_ vars are inlined at build time — static property access only.
const INVITE_URL = process.env.NEXT_PUBLIC_DISCORD_INVITE_URL;

/**
 * The Discord ask (docs/features/discord-growth.md §2.4) — a CARD in the
 * attention slot, never a modal: no backdrop, no focus trap, no timer; it stays
 * until answered or the pathname changes, and it obeys every hold rule (focused
 * routes, the consent gate, a focused text field, the settle time). WHETHER it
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
    onShow: () => {
      stampMoment("discord_ask", "shown");
      track("discord_modal_shown", { surface: "card" });
    },
    onDismiss: (reason) => {
      if (reason === "navigation" || reason === "tap") track("discord_modal_dismissed", { method: reason, surface: "card" });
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
