// The image lightbox's STAGE chrome, shared by the public `/i/<id>` page and the
// private `/images/<ref>` viewer (server components — the client leaves they
// mount are the existing `LightboxClose` and the filmstrip scroll effect):
//
//   • `LightboxScrim`           — the mobile top scrim: ✕ · "n / m" · actions
//   • `LightboxDesktopControls` — the desktop ✕ and the ‹ › arrows on the art
//   • `LightboxFilmstrip`       — the stage footer: the shelf, current one ringed
//   • `LightboxFunnelHeader`    — the rail's first zone: the subject + the CTA pair
//
// ONE definition each: the two pages must page, close and count the same way,
// and before this file the markup lived inline in `/i/[id]/page.tsx`.

import Link from "next/link";
import { LightboxClose } from "@/components/community/lightbox-close";
import { FilmstripList } from "@/components/community/filmstrip-scroll-into-view";
import { TagChip } from "@/components/community/tag-chip";
import { ScrollRow } from "@/components/ui/scroll-row";
import { TOUCH_ICON } from "@/lib/utils";

/** Lightbox hi-fi 2a: ✕ · counter pill · the page's own action cluster. The
 *  trailing cluster always renders (empty on the private viewer) so
 *  `justify-between` keeps the counter centred. */
export function LightboxScrim({
  closeHref,
  index,
  count,
  children,
}: {
  closeHref: string;
  /** Position in the shelf, or -1 when the image isn't in one (no counter). */
  index: number;
  count: number;
  children?: React.ReactNode;
}) {
  return (
    <div className="absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-2 bg-linear-to-b from-sidebar/80 to-transparent p-3 pb-8 lg:hidden">
      <LightboxClose
        closeHref={closeHref}
        className={`flex h-8 w-8 items-center justify-center rounded-full border border-border bg-card/85 text-foreground backdrop-blur pointer-coarse:h-11 pointer-coarse:w-11 ${TOUCH_ICON}`}
      />
      {index >= 0 ? (
        // Level with ✕ (32px, 44px on touch) and readable: it was 10px mono.
        <span className="flex h-8 items-center rounded-full bg-background/70 px-3 text-xs font-medium tabular-nums text-foreground/90 backdrop-blur pointer-coarse:mt-1.5">
          {`${index + 1} / ${count}`}
        </span>
      ) : null}
      <div className="flex items-center gap-1.5">{children}</div>
    </div>
  );
}

const ARROW =
  "absolute top-1/2 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-card/85 text-foreground backdrop-blur transition-colors hover:bg-secondary lg:flex";

/** Desktop: ✕ floats top-left on the art, ‹ › on its edges. `replace` on the
 *  arrows matches the keys and the filmstrip — paging must not stack history. */
export function LightboxDesktopControls({
  prevHref,
  nextHref,
  closeHref,
}: {
  prevHref: string | null;
  nextHref: string | null;
  closeHref: string;
}) {
  return (
    <>
      <LightboxClose
        closeHref={closeHref}
        className="absolute left-4 top-3.5 hidden h-8 w-8 items-center justify-center rounded-lg border border-border bg-card/90 text-foreground backdrop-blur transition-colors hover:bg-secondary lg:flex"
      />
      {prevHref ? (
        <Link replace href={prevHref} aria-label="Previous image" className={`left-4 ${ARROW}`}>
          ‹
        </Link>
      ) : null}
      {nextHref ? (
        <Link replace href={nextHref} aria-label="Next image" className={`right-4 ${ARROW}`}>
          ›
        </Link>
      ) : null}
    </>
  );
}

export interface FilmstripItem {
  key: string;
  href: string;
  /** `/img/<hash>?tile=1` (the 400 px WebP tile) — the cell is 36×48 px and a
   *  shelf can hold up to 200 of them, so never the master. Content-addressed,
   *  so the thumb needs no cache-buster. */
  url: string;
  current: boolean;
}

/**
 * §3a: the stage footer is the SHELF this image sits in, one tap per sibling,
 * current one ringed. Same rows the ‹ › arrows page through, so the two agree
 * by construction. `replace` matches the arrows. Renders nothing for a shelf
 * of one (nothing to page). Thumbs load lazily — on the private viewer the
 * strip can be 200 authorizing `/img/<hash>` hits otherwise — and the current
 * one is scrolled into view (`FilmstripList`).
 */
export function LightboxFilmstrip({ items, alt }: { items: FilmstripItem[]; alt: string }) {
  if (items.length < 2) return null;
  return (
    <div className="hidden h-[68px] shrink-0 items-center justify-center border-t border-border/60 px-4 lg:flex">
      <FilmstripList className="flex max-w-full items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {items.map((s) => (
          <li key={s.key} className="shrink-0">
            <Link
              replace
              href={s.href}
              aria-label={alt}
              aria-current={s.current ? "true" : undefined}
              className="block"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={s.url}
                alt=""
                width={36}
                height={48}
                loading="lazy"
                className={
                  s.current
                    ? "h-12 w-9 rounded-md object-cover object-top outline-2 outline-offset-1 outline-primary"
                    : "h-12 w-9 rounded-md border border-border object-cover object-top opacity-55 transition-opacity hover:opacity-100"
                }
              />
            </Link>
          </li>
        ))}
      </FilmstripList>
    </div>
  );
}

export interface FunnelAction {
  href: string;
  label: string;
  /** The Studio door wears the ✦ glyph, whichever slot it sits in. */
  studio?: boolean;
}

function FunnelCta({ action, primary }: { action: FunnelAction; primary: boolean }) {
  return (
    <Link
      href={action.href}
      className={
        primary
          ? "flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 pointer-coarse:min-h-11"
          : "flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs font-semibold text-foreground transition-colors hover:bg-secondary pointer-coarse:min-h-11"
      }
    >
      {action.studio ? (
        <span
          aria-hidden
          className={primary ? "text-[11px] text-primary-foreground/80" : "text-[11px] text-primary"}
        >
          ✦
        </span>
      ) : null}
      {action.label}
    </Link>
  );
}

/**
 * The rail's FUNNEL HEADER (lightbox hi-fi 1b, §2a/§3a): the subject this image
 * is of — avatar, name, up to three tags — and the CTA PAIR, both doors the
 * image opens, side by side. The public page puts Start chat first and the
 * Studio second (a reader's next step is to talk); the owner's viewer puts the
 * Studio first (the image IS Studio output, "more like this" is the next step).
 * One component, so the two rails cannot drift.
 */
export function LightboxFunnelHeader({
  avatarUrl,
  name,
  href,
  tags = [],
  primary,
  secondary,
}: {
  avatarUrl: string | null;
  name: string;
  /** Where the name goes: the character page, or the owner's editor. */
  href: string;
  tags?: string[];
  primary: FunnelAction;
  secondary?: FunnelAction;
}) {
  return (
    <div className="flex flex-none flex-col gap-2.5 border-b border-border/60 p-3.5">
      <div className="flex items-center gap-2.5">
        {avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={avatarUrl}
            alt=""
            width={36}
            height={44}
            className="h-11 w-9 shrink-0 rounded-lg border border-border object-cover object-top"
          />
        ) : (
          <span
            aria-hidden
            className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg border border-dashed border-border text-sm text-muted-foreground"
          >
            ✦
          </span>
        )}
        <div className="min-w-0 flex-1">
          <Link href={href} className="block truncate text-sm leading-6 font-semibold hover:underline">
            {name}
          </Link>
          {/* Tags demoted to the subtitle line (1b): the shared chip in quiet
              clothes — bare mono text, no pill. */}
          {tags.length ? (
            <ScrollRow role="list" className="gap-1.5 whitespace-nowrap">
              {tags.slice(0, 3).map((t) => (
                <div role="listitem" key={t}>
                  <TagChip
                    tag={t}
                    className="border-0 bg-transparent p-0 text-[10px] leading-4 text-primary/70 hover:bg-transparent hover:text-primary"
                  />
                </div>
              ))}
            </ScrollRow>
          ) : null}
        </div>
      </div>
      <div className="flex gap-2">
        <FunnelCta action={primary} primary />
        {secondary ? <FunnelCta action={secondary} primary={false} /> : null}
      </div>
    </div>
  );
}
