"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { DiscordIcon } from "@/components/brand-icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { track } from "@/lib/analytics/analytics-client";
import {
  evaluateModal,
  markShown,
  recordDiscordClick,
} from "@/lib/discord/discord-funnel";
import { cn } from "@/lib/utils";
import { isChatRoom } from "@/lib/app-urls";
import { isWelcomeLanding } from "@/components/celebrations/celebrations";

// NEXT_PUBLIC_ vars are inlined at build time — static property access only.
const INVITE_URL = process.env.NEXT_PUBLIC_DISCORD_INVITE_URL;

const VALUE_PROPS = [
  "Early access and sneak peeks before they ship",
  "Help from the community when you're stuck",
  "New character drops land in Discord first",
];

/**
 * Discord invite ask for signed-in users (docs/features/discord-growth.md §2.4).
 * Self-gating: mount it unconditionally in the authenticated (app) shell and it
 * decides client-side — after first paint — whether to show. All gating lives
 * in `@/lib/discord-funnel`: a first-visit ask, then gentle re-asks once the
 * user has chatted enough and a long cooldown has passed, paused whenever they
 * click any Discord link. The "shown" flag is written at show time, so a reload
 * mid-modal never re-pops it. Because this lives in the (app) layout (not the
 * /chat layout), re-asks only land when the user is done chatting. Renders
 * nothing when the invite URL is unconfigured. Mirrors ConfirmDialog.
 */
export function DiscordInviteModal() {
  const [open, setOpen] = React.useState(false);
  const pathname = usePathname();

  React.useEffect(() => {
    if (!INVITE_URL || open) return;
    // Belt-and-suspenders: never interrupt an active chat (this layout doesn't
    // mount there anyway). Re-evaluating on pathname change lets a re-ask fire
    // when the user lands on a calm page, not only on a hard mount.
    // The chat ROOM only — the index and /chats/import are ordinary app pages.
    if (isChatRoom(pathname)) return;
    // The signup welcome owns its landing; the first-visit ask waits a page.
    if (isWelcomeLanding(pathname)) return;
    const { show, trigger } = evaluateModal();
    if (!show) return;
    // Reveal inside an async boundary so the open isn't a synchronous setState in
    // the effect body; markShown()/track() ride along with it.
    void (async () => {
      markShown();
      setOpen(true);
      track("discord_modal_shown", { trigger });
    })();
  }, [pathname, open]);

  const dismiss = React.useCallback(
    (method: "button" | "backdrop" | "escape") => {
      track("discord_modal_dismissed", { method });
      setOpen(false);
    },
    []
  );

  // Escape routes through dismiss() so the reason is still recorded.
  const escapeClose = React.useCallback(() => dismiss("escape"), [dismiss]);
  const cardRef = useDialogChrome<HTMLDivElement>(open, escapeClose);

  if (!INVITE_URL || !open) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Join the Char Discord"
      onClick={() => dismiss("backdrop")}
      className="fixed inset-0 z-dialog flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs animate-in fade-in duration-150"
    >
      <div
        ref={cardRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl border bg-card p-6 shadow-2xl animate-in zoom-in-95 duration-150"
      >
        <div className="flex items-center gap-3">
          <DiscordIcon className="h-10 w-10 shrink-0 text-discord-brand" />
          <h2 className="text-lg font-semibold">Join the Char Discord</h2>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          The community is where Char happens:
        </p>
        <ul className="mt-2 space-y-1.5 text-sm text-muted-foreground">
          {VALUE_PROPS.map((prop) => (
            <li key={prop} className="flex gap-2">
              <span aria-hidden="true" className="text-discord-brand">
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
              recordDiscordClick();
              track("discord_modal_joined", { source: "modal" });
              setOpen(false);
            }}
            className={cn(
              buttonVariants(),
              "bg-discord-brand text-white hover:bg-discord-brand-hover"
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
