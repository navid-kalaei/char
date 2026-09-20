"use client";

/**
 * The shared Share affordance (community architecture §6, retention wireframe
 * §5e) — one component, five mounts: the character page, a published story, the
 * image lightbox, a persona page and a profile.
 *
 * Three things it deliberately does:
 *
 *  • **Previews the exact OG card that will unfurl.** The wireframe's reason is
 *    the whole point of the blurred-explicit variant (decision 16): a user
 *    posting an explicit link should SEE that the preview is safe to paste
 *    before they paste it. The `<img>` is only mounted while the panel is open,
 *    so no page pays for a 1200×630 render it never shows.
 *  • **Builds the URL from `window.location.origin` + a canonical path.** The
 *    path always comes from `lib/community/urls.ts` (fragility rule 3 — no
 *    hand-built community path anywhere), and the origin from the browser, so a
 *    share link is right on every host without an env var reaching the client.
 *  • **Never guesses the presentation.** Wide viewport → the wireframe's
 *    anchored popover; narrow → the bottom sheet, with the OS share sheet
 *    behind "More" on touch devices (`navigator.share`).
 *
 * DEVIATION from wireframe §5e, recorded: Share is its OWN button beside the ⋯
 * rather than an item inside it. The ⋯ (`ReportMenu`) is hidden on your own
 * content — you cannot report yourself — and sharing your own work is the single
 * most likely share on the platform, so putting Share inside that menu would
 * hide it from exactly the person most likely to want it.
 */

import * as React from "react";
import { useMediaQuery } from "usehooks-ts";
import { usePostHog } from "posthog-js/react";
import { Check, Copy, MoreHorizontal, Share2 } from "lucide-react";
import { DiscordIcon, RedditIcon, XIcon } from "@/components/brand-icons";
import type { EntityViewProps, ShareChannel } from "@/lib/community/analytics";
import { Modal } from "@/components/ui/modal";
import { usePopoverDismiss } from "@/lib/hooks/use-popover-dismiss";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { cn } from "@/lib/utils";

export interface ShareSheetProps {
  /** Canonical site-relative path — ALWAYS from `lib/community/urls.ts`. */
  path: string;
  /** The OG card path for this surface (`ogImageUrl(...)`) — the preview. */
  ogPath: string;
  /** What is being shared, used as the X/Reddit text and the panel title. */
  title: string;
  /** Names the thing in the panel title and the button label ("character"). */
  label: string;
  /** True when the OG card renders the blurred variant — surfaces the wireframe's
   *  "links stay SFW-safe to paste anywhere" reassurance instead of leaving the
   *  blur looking like a bug. */
  explicit?: boolean;
  /** The SAME §9 entity contract this surface hands `TrackEntityView`, so
   *  `entity_shared` and `entity_viewed` aggregate on one key (rule 11). Pass
   *  the page's existing object — never a second hand-built one. */
  entity: EntityViewProps;
  /**
   * §04: "same button, same spot in the action row on all five public
   * surfaces" — so the bordered ↗ Share button is the DEFAULT. `icon` is for
   * the two mounts that sit ON the art (the character page's mobile art header
   * and the lightbox chrome), where a labelled button would cover the image the
   * chrome exists to show.
   */
  variant?: "button" | "icon";
  /** Which way the desktop popover opens. `up` is for triggers pinned to the
   *  bottom of the viewport (the lightbox stage footer), where a downward
   *  panel would render off-screen. The narrow-viewport sheet is unaffected. */
  placement?: "down" | "up";
  className?: string;
}

const COPIED_MS = 2000;

/** Discord has no web share intent — the design's row copies the link and opens
 *  the app, which is what "share to Discord" actually means in practice. */
const DISCORD_URL = "https://discord.com/app";

/** Absolute URL for the current host. Only ever called from the open panel (a
 *  client-only subtree), so `window` is present — the `path` fallback keeps this
 *  honest rather than throwing if that ever stops being true. */
function absolute(path: string): string {
  return typeof window === "undefined" ? path : `${window.location.origin}${path}`;
}

function xIntent(url: string, text: string): string {
  return `https://x.com/intent/post?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
}

function redditIntent(url: string, title: string): string {
  return `https://www.reddit.com/submit?url=${encodeURIComponent(url)}&title=${encodeURIComponent(title)}`;
}

/** §04: every destination is one full-width row, hairline-separated, ≥44px on
 *  touch. Same class on the popover and the sheet so the two can't drift. */
const ROW =
  "flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-secondary/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:min-h-11";
/** The 28px rounded-square glyph tile that leads every row. */
const TILE =
  "flex h-7 w-7 shrink-0 items-center justify-center rounded-7 border border-border bg-secondary text-[12px] font-bold text-foreground";
/** The trailing hint glyph (⧉ = copies, ↗ = leaves the site). */
const HINT = "ml-auto shrink-0 text-[11px] text-muted-foreground/60";

/**
 * The panel body — identical in the popover and the sheet, so the two
 * presentations can never drift in what they offer.
 *
 * EXPORTED because the publish-success modals need the same rows and already
 * own a dialog: mounting `ShareSheet` inside one would nest a second dialog
 * (and a popover) in the first. They render this directly instead, so "share
 * the thing you just published" and "share the thing you're looking at" can
 * never offer different destinations.
 */
export function SharePanel({
  path,
  ogPath,
  title,
  explicit = false,
  entity,
}: {
  path: string;
  ogPath: string;
  title: string;
  explicit?: boolean;
  entity: EntityViewProps;
}) {
  // The OS HANDOFF is keyed to the pointer, which is the honest signal for
  // "this device has a share sheet". `navigator.share` exists on some desktop
  // browsers too, but the wireframe hands off to the OS only from mobile — on
  // desktop the named destinations ARE the affordance. Resolved HERE rather
  // than passed in, so the second mount can't get it wrong.
  const coarse = useCoarsePointer();
  const canNativeShare = coarse && typeof navigator !== "undefined" && !!navigator.share;
  // PostHog ONLY, for the same reason TrackEntityView is: this mounts on
  // logged-out-reachable pages and `/api/analytics/events` is `withUser`, so a
  // dual-fire would 401 on exactly the visitors whose shares we most want to
  // count.
  const posthog = usePostHog();
  const shared = React.useCallback(
    (share_channel: ShareChannel) => posthog?.capture("entity_shared", { ...entity, share_channel }),
    [posthog, entity],
  );
  // Three states, not a boolean: a DENIED clipboard permission (Safari without a
  // user gesture, a locked-down enterprise profile, any non-secure origin) must
  // not read as "nothing happened" — that is the client half of fragility rule 7
  // applied to an action. The fallback selects the URL so ⌘C still works.
  const [copyState, setCopyState] = React.useState<"idle" | "done" | "failed">("idle");
  const url = absolute(path);

  /** Writes the link to the clipboard and reports whether it landed — shared by
   *  the Copy row and the Discord row, which is a copy plus a hand-off. */
  async function copyLink(): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(url);
      setCopyState("done");
      // Bare one-shot timer: it fires once and React ignores a setState on an
      // unmounted tree (see scripts/client-cleanup-guard.mjs's scope note).
      setTimeout(() => setCopyState("idle"), COPIED_MS);
      return true;
    } catch {
      setCopyState("failed");
      return false;
    }
  }

  function copy() {
    // Only counts on SUCCESS — a blocked clipboard is not a share.
    void copyLink().then((ok) => ok && shared("copy"));
  }

  function toDiscord() {
    void copyLink().then((ok) => ok && shared("discord"));
    // Opened in the SAME tick as the click, not after awaiting the clipboard:
    // a window.open behind an await is what Safari's popup blocker eats.
    window.open(DISCORD_URL, "_blank", "noopener,noreferrer");
  }

  const copied = copyState === "done";

  async function nativeShare() {
    try {
      await navigator.share({ title, url });
      // Resolves only when the OS sheet actually handed off; a dismissal
      // rejects, so this counts real shares, not opens.
      shared("native");
    } catch {
      // Includes the user dismissing the OS sheet — not a failure.
    }
  }

  return (
    <div className="flex flex-col">
      {/* The exact card that will unfurl. `unoptimized` by construction: this is
          a generated PNG route, not a static asset, so <img> is correct here.
          DESIGN-DEVIATION: §04 draws no preview. It stays because it is the
          whole reason the blurred-explicit OG variant exists (decision 16) — a
          user pasting an explicit link has to SEE that the card is safe. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={ogPath}
        alt=""
        width={1200}
        height={630}
        // Rule 13 for an IMAGE: a card that fails to render must not leave an
        // empty framed box sitting there looking like a broken preview. It
        // removes itself instead — the rows below are the point, and nothing
        // about sharing depends on the preview succeeding.
        onError={(e) => {
          e.currentTarget.style.display = "none";
        }}
        className="mx-2.5 mt-2.5 aspect-[1200/630] w-[calc(100%-1.25rem)] rounded-lg border border-border bg-secondary/40 object-cover"
      />

      <div className="mt-2.5 flex flex-col divide-y divide-border/60 border-t border-border/60">
        {/* §04: the copy row swaps IN PLACE to a green ✓ for ~2s and the panel
            stays open — copying shouldn't feel like the end of the interaction. */}
        <button
          type="button"
          onClick={copy}
          aria-label={copied ? "Link copied" : "Copy link"}
          className={cn(ROW, copied && "bg-success/8")}
        >
          <span aria-hidden className={cn(TILE, copied && "border-success/40 bg-success/20")}>
            {copied ? (
              <Check className="h-3.5 w-3.5 text-success" />
            ) : (
              <Copy className="h-3.5 w-3.5 text-foreground" />
            )}
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span
              className={cn(
                "text-[13px] font-semibold",
                copied ? "text-success" : "text-foreground",
              )}
            >
              {copied ? "Link copied" : "Copy link"}
            </span>
            <span className="truncate font-mono text-[10px] text-muted-foreground">{url}</span>
          </span>
        </button>

        <button type="button" onClick={toDiscord} className={ROW}>
          <span
            aria-hidden
            className={cn(TILE, "border-discord/35 bg-discord/15 text-discord")}
          >
            <DiscordIcon className="h-3.5 w-3.5" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-px">
            <span className="text-[13px] text-foreground/90">Share to Discord</span>
            <span className="text-[9.5px] text-muted-foreground">copies link · opens Discord</span>
          </span>
          <span aria-hidden className={HINT}>
            ⧉
          </span>
        </button>

        <a
          href={redditIntent(url, title)}
          target="_blank"
          rel="noreferrer noopener"
          onClick={() => shared("reddit")}
          className={ROW}
        >
          <span aria-hidden className={TILE}>
            <RedditIcon className="h-3.5 w-3.5" />
          </span>
          <span className="text-[13px] text-foreground/90">Share to Reddit</span>
          <span aria-hidden className={HINT}>
            ↗
          </span>
        </a>

        <a
          href={xIntent(url, title)}
          target="_blank"
          rel="noreferrer noopener"
          onClick={() => shared("x")}
          className={ROW}
        >
          <span aria-hidden className={TILE}>
            <XIcon className="h-3 w-3" />
          </span>
          <span className="text-[13px] text-foreground/90">Share to X</span>
          <span aria-hidden className={HINT}>
            ↗
          </span>
        </a>

        {canNativeShare ? (
          <button type="button" onClick={() => void nativeShare()} className={ROW}>
            <span aria-hidden className={TILE}>
              <MoreHorizontal className="h-3.5 w-3.5" />
            </span>
            <span className="text-[13px] text-foreground/90">More…</span>
            <span aria-hidden className={HINT}>
              ↗
            </span>
          </button>
        ) : null}
      </div>

      {copyState === "failed" ? (
        // Rule 13: a denied clipboard is its own state, and it must leave a way
        // through — the link is rendered selectable and focused for ⌘C.
        <div role="alert" className="flex flex-col gap-1.5 px-3.5 py-3">
          <p className="text-[11.5px] leading-relaxed text-destructive">
            Your browser blocked the clipboard — copy the link below with ⌘/Ctrl+C.
          </p>
          <input
            ref={(el) => el?.select()}
            readOnly
            value={url}
            aria-label="Link to share"
            onFocus={(e) => e.currentTarget.select()}
            className="w-full truncate rounded-md border border-border bg-secondary/30 px-2 py-1.5 font-mono text-[11px] text-muted-foreground outline-hidden"
          />
        </div>
      ) : null}

      {explicit ? (
        <p className="px-3.5 py-2.5 text-[11.5px] leading-relaxed text-muted-foreground/80">
          This link previews with a blurred card — safe to paste anywhere.
        </p>
      ) : null}
    </div>
  );
}

export function ShareSheet({
  path,
  ogPath,
  title,
  label,
  explicit = false,
  entity,
  variant = "button",
  placement = "down",
  className,
}: ShareSheetProps) {
  const [open, setOpen] = React.useState(false);
  // PRESENTATION is keyed to the VIEWPORT, not the pointer: an anchored 320px
  // popover is a layout decision, and a narrow window has no room for one
  // whatever the input device is. `640px` is Tailwind's `sm`, which is exactly
  // where Modal itself stops being a full-width sheet.
  const narrow = useMediaQuery("(max-width: 639px)");
  const close = React.useCallback(() => setOpen(false), []);
  const popoverRef = usePopoverDismiss<HTMLDivElement>(open && !narrow, close);

  const trigger = (
    <button
      type="button"
      onClick={() => setOpen((o) => !o)}
      aria-expanded={open}
      aria-haspopup="dialog"
      aria-label={`Share this ${label}`}
      className={
        variant === "icon"
          ? "flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-secondary/40 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-11 pointer-coarse:w-11"
          : "flex items-center gap-1.5 rounded-9 border border-border bg-card px-3.5 py-2 text-[12.5px] font-medium text-foreground transition-colors hover:bg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
      }
    >
      <Share2
        className={variant === "icon" ? "h-4 w-4" : "h-3.5 w-3.5 text-muted-foreground"}
        aria-hidden
      />
      {variant === "icon" ? null : "Share"}
    </button>
  );

  const body = <SharePanel path={path} ogPath={ogPath} title={title} explicit={explicit} entity={entity} />;

  // Narrow: the Modal is already a full-width bottom sheet under `sm` (see
  // components/ui/modal.tsx) and brings Escape, scroll lock and focus handling
  // with it — reimplementing a sheet here would be a second dialog.
  if (narrow) {
    return (
      <div className={cn("relative", className)}>
        {trigger}
        <Modal
          open={open}
          title="Share"
          onClose={close}
          // A portal escapes the page's mask; the link slug and the Reddit/X
          // hrefs carry the shared thing's name.
          className="ph-no-capture sm:max-w-md"
          // §04's mobile sheet ends in an explicit Cancel — a thumb-reachable
          // dismissal for a sheet whose ✕ sits at the far top corner.
          footer={
            <button
              type="button"
              onClick={close}
              className="w-full rounded-9 border border-border py-2.5 text-center text-[13px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground pointer-coarse:min-h-11"
            >
              Cancel
            </button>
          }
        >
          {/* Negative inset: the rows are edge-to-edge in the design, and
              Modal's body carries its own padding. */}
          <div className="-mx-4 -mb-4 -mt-2">{body}</div>
        </Modal>
      </div>
    );
  }

  return (
    <div ref={popoverRef} className={cn("relative", className)}>
      {trigger}
      {open ? (
        <div
          role="dialog"
          aria-label={`Share this ${label}`}
          className={cn(
            "absolute right-0 z-30 w-[290px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-[0_20px_50px_rgba(0,0,0,.55)]",
            placement === "up" ? "bottom-full mb-2" : "mt-2",
          )}
        >
          {body}
        </div>
      ) : null}
    </div>
  );
}
