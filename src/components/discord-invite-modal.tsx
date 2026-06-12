"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { DiscordIcon } from "@/components/brand-icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { track } from "@/lib/analytics-client";
import { cn } from "@/lib/utils";

// NEXT_PUBLIC_ vars are inlined at build time — static property access only.
const INVITE_URL = process.env.NEXT_PUBLIC_DISCORD_INVITE_URL;
const SEEN_KEY = "loob:discord-modal:v1";

const VALUE_PROPS = [
  "Early access and sneak peeks before they ship",
  "Help from the community when you're stuck",
  "New character drops land in Discord first",
];

/**
 * One-time Discord invite ask for signed-in users (docs/SOCIAL_GROWTH_DISCORD.md
 * §2.4). Self-gating: mount it unconditionally in the authenticated shell and
 * it decides client-side — after first paint — whether to show. The "seen"
 * flag is written at show time, so a reload mid-modal never re-pops it and
 * every dismissal path is permanent for free. Renders nothing when the invite
 * URL is unconfigured. Mirrors the ConfirmDialog interaction model.
 */
export function DiscordInviteModal() {
  const [open, setOpen] = React.useState(false);

  React.useEffect(() => {
    if (!INVITE_URL) return;
    try {
      if (localStorage.getItem(SEEN_KEY)) return;
      localStorage.setItem(SEEN_KEY, new Date().toISOString());
    } catch {
      return; // storage denied (private browsing etc.) — never show
    }
    setOpen(true);
    track("discord_modal_shown", { trigger: "first_visit" });
  }, []);

  const dismiss = React.useCallback(
    (method: "button" | "backdrop" | "escape") => {
      track("discord_modal_dismissed", { method });
      setOpen(false);
    },
    []
  );

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss("escape");
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, dismiss]);

  if (!INVITE_URL || !open) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Join the loob Discord"
      onClick={() => dismiss("backdrop")}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm animate-in fade-in duration-150"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl border bg-card p-6 shadow-2xl animate-in zoom-in-95 duration-150"
      >
        <div className="flex items-center gap-3">
          <DiscordIcon className="h-10 w-10 shrink-0 text-[#5865F2]" />
          <h2 className="text-lg font-semibold">Join the loob Discord</h2>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          The community is where loob happens:
        </p>
        <ul className="mt-2 space-y-1.5 text-sm text-muted-foreground">
          {VALUE_PROPS.map((prop) => (
            <li key={prop} className="flex gap-2">
              <span aria-hidden="true" className="text-[#5865F2]">
                •
              </span>
              {prop}
            </li>
          ))}
        </ul>
        <div className="mt-6 flex items-center justify-end gap-3">
          <Button type="button" variant="ghost" onClick={() => dismiss("button")}>
            Maybe later
          </Button>
          <a
            href={INVITE_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => {
              track("discord_modal_joined", { source: "modal" });
              setOpen(false);
            }}
            className={cn(
              buttonVariants(),
              "bg-[#5865F2] text-white hover:bg-[#4752C4]"
            )}
          >
            Join Discord
          </a>
        </div>
      </div>
    </div>,
    document.body
  );
}
