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
import { Check, Copy, Link2, Share2 } from "lucide-react";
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
  className?: string;
}

const COPIED_MS = 2000;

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

const DESTINATION =
  "flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-border bg-secondary/40 px-3 py-2 text-[13px] font-medium text-foreground transition-colors hover:bg-secondary";

/** The panel body — identical in the popover and the sheet, so the two
 *  presentations can never drift in what they offer. */
function ShareBody({
  path,
  ogPath,
  title,
  explicit,
  entity,
  canNativeShare,
}: {
  path: string;
  ogPath: string;
  title: string;
  explicit: boolean;
  entity: EntityViewProps;
  canNativeShare: boolean;
}) {
  // PostHog ONLY, for the same reason TrackEntityView is: this mounts on
  // logged-out-reachable pages and `/api/analytics/event` is `withUser`, so a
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
  const urlRef = React.useRef<HTMLInputElement | null>(null);
  const url = absolute(path);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopyState("done");
      // Only on SUCCESS — a blocked clipboard is not a share.
      shared("copy");
      // Bare one-shot timer: it fires once and React ignores a setState on an
      // unmounted tree (see scripts/client-cleanup-guard.mjs's scope note).
      setTimeout(() => setCopyState("idle"), COPIED_MS);
    } catch {
      setCopyState("failed");
      urlRef.current?.select();
    }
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
    <div className="flex flex-col gap-3">
      {/* The exact card that will unfurl. `unoptimized` by construction: this is
          a generated PNG route, not a static asset, so <img> is correct here. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={ogPath}
        alt=""
        width={1200}
        height={630}
        className="aspect-[1200/630] w-full rounded-lg border border-border bg-secondary/40 object-cover"
      />

      <div className="flex items-center gap-2 rounded-lg border border-border bg-secondary/30 px-2.5 py-2">
        <Link2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
        {/* Readonly input rather than text: it is selectable and focusable, so
            the manual path exists whether or not the Clipboard API answers. */}
        <input
          ref={urlRef}
          readOnly
          value={url}
          aria-label="Link to share"
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 truncate bg-transparent text-[12.5px] text-muted-foreground outline-hidden"
        />
        <button
          type="button"
          onClick={() => void copy()}
          aria-label={copied ? "Link copied" : "Copy link"}
          className="flex shrink-0 items-center gap-1.5 rounded-md bg-primary px-2.5 py-1 text-[12.5px] font-semibold text-primary-foreground transition-opacity hover:opacity-90"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5" aria-hidden />
              Copied
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" aria-hidden />
              Copy
            </>
          )}
        </button>
      </div>

      <div className="flex items-center gap-2">
        <a
          href={xIntent(url, title)}
          target="_blank"
          rel="noreferrer noopener"
          onClick={() => shared("x")}
          className={DESTINATION}
        >
          X
        </a>
        <a
          href={redditIntent(url, title)}
          target="_blank"
          rel="noreferrer noopener"
          onClick={() => shared("reddit")}
          className={DESTINATION}
        >
          Reddit
        </a>
        {canNativeShare ? (
          <button type="button" onClick={() => void nativeShare()} className={DESTINATION}>
            More…
          </button>
        ) : null}
      </div>

      {copyState === "failed" ? (
        <p role="alert" className="text-[11.5px] leading-relaxed text-destructive">
          Your browser blocked the clipboard — the link is selected above, press ⌘/Ctrl+C.
        </p>
      ) : null}

      {explicit ? (
        <p className="text-[11.5px] leading-relaxed text-muted-foreground/80">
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
  className,
}: ShareSheetProps) {
  const [open, setOpen] = React.useState(false);
  // PRESENTATION is keyed to the VIEWPORT, not the pointer: an anchored 320px
  // popover is a layout decision, and a narrow window has no room for one
  // whatever the input device is. `640px` is Tailwind's `sm`, which is exactly
  // where Modal itself stops being a full-width sheet.
  const narrow = useMediaQuery("(max-width: 639px)");
  // The OS HANDOFF is keyed to the pointer, which is the honest signal for "this
  // device has a share sheet". `navigator.share` exists on some desktop browsers
  // too, but the wireframe hands off to the OS only from mobile — on desktop the
  // named destinations ARE the affordance.
  const coarse = useCoarsePointer();
  const close = React.useCallback(() => setOpen(false), []);
  const popoverRef = usePopoverDismiss<HTMLDivElement>(open && !narrow, close);

  const canNativeShare = coarse && typeof navigator !== "undefined" && !!navigator.share;

  const trigger = (
    <button
      type="button"
      onClick={() => setOpen((o) => !o)}
      aria-expanded={open}
      aria-haspopup="dialog"
      aria-label={`Share this ${label}`}
      className="flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-secondary/40 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Share2 className="h-4 w-4" aria-hidden />
    </button>
  );

  const body = (
    <ShareBody
      path={path}
      ogPath={ogPath}
      title={title}
      explicit={explicit}
      entity={entity}
      canNativeShare={canNativeShare}
    />
  );

  // Narrow: the Modal is already a full-width bottom sheet under `sm` (see
  // components/ui/modal.tsx) and brings Escape, scroll lock and focus handling
  // with it — reimplementing a sheet here would be a second dialog.
  if (narrow) {
    return (
      <div className={cn("relative", className)}>
        {trigger}
        <Modal open={open} title={`Share this ${label}`} onClose={close} className="sm:max-w-md">
          {body}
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
          className="absolute right-0 z-30 mt-1.5 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-card text-card-foreground p-3 shadow-lg"
        >
          <p className="mb-2.5 text-[13px] font-semibold text-foreground">Share this {label}</p>
          {body}
        </div>
      ) : null}
    </div>
  );
}
