"use client";

import { DiscordIcon } from "@/components/brand-icons";
import { track } from "@/lib/analytics/analytics-client";
import { evaluateModal, markShown, recordDiscordClick } from "@/lib/discord/discord-funnel";
import { showMoment } from "./moments-store";

// NEXT_PUBLIC_ vars are inlined at build time — static property access only.
const INVITE_URL = process.env.NEXT_PUBLIC_DISCORD_INVITE_URL;

export const DISCORD_ASK_KEY = "discord_ask";

/**
 * The Discord ask (docs/features/discord-growth.md §2.4) — a CARD in the
 * attention slot, never a modal: no backdrop, no focus trap, no timer; it stays
 * until answered or the pathname changes, and it obeys every hold rule (focused
 * routes, the consent gate, a focused text field, the settle time). `<Moments/>`
 * requests it once per pathname on a full, signed-in shell; the funnel decides
 * whether it is due, and the "shown" stamp lands when the card actually SHOWS.
 * The PostHog event names are the modal's (history stays comparable) with
 * `surface: "card"`.
 */
export function requestDiscordAsk(): void {
  if (!INVITE_URL) return;
  // ponytail: the gate is the per-device localStorage funnel; Session 2 replaces
  // evaluateModal/markShown/recordDiscordClick here with GET/POST /api/moments.
  const { show, trigger } = evaluateModal();
  if (!show) return;
  showMoment({
    key: DISCORD_ASK_KEY,
    kind: "ask",
    priority: "ask",
    icon: <DiscordIcon className="size-6 text-discord-brand" />,
    title: "Your story has company",
    body: "Char's Discord is where people share what they're making and get help when they're stuck.",
    onShow: () => {
      markShown();
      track("discord_modal_shown", { trigger, surface: "card" });
    },
    onDismiss: (reason) => {
      if (reason === "navigation") track("discord_modal_dismissed", { method: "navigation", surface: "card" });
    },
    actions: {
      primary: {
        label: "Join Discord",
        href: INVITE_URL,
        className: "bg-discord-brand text-white hover:bg-discord-brand-hover",
        onSelect: () => {
          recordDiscordClick();
          track("discord_modal_joined", { source: "modal", surface: "card" });
        },
      },
      secondary: {
        label: "No thanks",
        onSelect: () => track("discord_modal_dismissed", { method: "button", surface: "card" }),
      },
    },
  });
}
