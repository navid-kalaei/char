import { Page } from "@/components/page";
import type { Metadata } from "next";
import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { listFavorites, FAVORITES_PER_TAB } from "@/lib/community/favorites";
import { FAVORITE_TARGET_KINDS, FAVORITE_TAB_LABELS } from "@/lib/community/types";
import { favoriteTabValue, parseFavoriteTab } from "@/lib/community/validators";
import { FAVORITES_PATH } from "@/lib/community/urls";
import { firstValue, withParam } from "@/lib/url-params";
import { FavoriteCell } from "./favorite-cell";

/**
 * `/favorites` — the private saved list (community §7, Epic G, retention
 * wireframe §2b–2d).
 *
 * It sits in the `(app)` route group, which is the whole access story: that
 * layout already redirects a logged-out visitor to /login and enforces the 18+
 * and onboarding gates, so this page inherits all of them and adds no fifth
 * gate mount (auth.md §13 — the route-group trap). `requireUserId()` on top is
 * the page's own belt-and-braces, and what scopes every read.
 *
 * Three tabs, one per favoritable kind, as a plain `?tab=` LINK — server state,
 * so a tab is shareable, back-button-able and needs no client component. Each
 * tab keeps its own recently-saved order. The URL value is the PLURAL noun
 * (§11.8), derived from the kind rather than listed twice.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Favorites · Char",
  // Private page — never indexed, and it is behind a session anyway.
  robots: { index: false },
};

type PageProps = { searchParams: Promise<{ [key: string]: string | string[] | undefined }> };

export default async function FavoritesPage(props: PageProps) {
  const userId = await requireUserId();
  const active = parseFavoriteTab(firstValue((await props.searchParams).tab));

  // All three tabs, so the counts beside the tab labels are real. Each is one
  // capped index scan of this user's rows joined to its target table — a
  // tombstoned or archived target drops out silently (§5).
  const lists = await Promise.all(FAVORITE_TARGET_KINDS.map((kind) => listFavorites(userId, kind)));
  const byKind = new Map(FAVORITE_TARGET_KINDS.map((kind, i) => [kind, lists[i] ?? []]));
  const items = byKind.get(active) ?? [];

  return (
    <Page>
      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">Favorites</h1>
        <p className="font-mono text-[10px] text-muted-foreground/70">
          Private to you
        </p>
      </header>

      <nav aria-label="Favorite types" className="mt-5 flex gap-5 border-b border-border">
        {FAVORITE_TARGET_KINDS.map((kind) => {
          const selected = kind === active;
          const n = (byKind.get(kind) ?? []).length;
          return (
            <Link
              key={kind}
              href={withParam(FAVORITES_PATH, "tab", favoriteTabValue(kind))}
              aria-current={selected ? "page" : undefined}
              className={`-mb-px flex items-center gap-1.5 border-b-2 pb-3 text-[13px] transition-colors pointer-coarse:min-h-11 ${
                selected
                  ? "border-primary font-semibold text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {FAVORITE_TAB_LABELS[kind]}
              {n > 0 ? (
                <span className="font-mono text-[10px] tabular-nums text-muted-foreground/70">
                  {n}
                </span>
              ) : null}
            </Link>
          );
        })}
      </nav>

      {items.length === 0 ? (
        // The teaching empty state (§2c): show the exact glyph they are looking
        // for, state the privacy promise in one line, and point at the surface
        // where they will first meet one. Scoped per tab, deliberately — an
        // empty Images tab says the same thing about images.
        <div className="flex flex-col items-center gap-4 py-20 text-center">
          {/* §2c shows the exact glyph the user is hunting for, in the star's
              own square, dashed because nothing is saved yet. */}
          <span
            aria-hidden
            className="flex size-14 items-center justify-center rounded-lg border-[1.5px] border-dashed border-border text-2xl text-muted-foreground"
          >
            ☆
          </span>
          <div className="space-y-2">
            <p className="text-[15px] font-semibold">Nothing saved yet</p>
            <p className="mx-auto max-w-[230px] text-xs leading-relaxed text-muted-foreground">
              Tap the ☆ star on any character, chat or image to keep it here — privately.
              No one is notified.
            </p>
          </div>
          {/* DESIGN-DEVIATION: §2c draws this CTA as the neutral outline button,
              not the solid blue the character page's empty states use — an
              empty private list is an invitation, not the page's primary act. */}
          <Link
            href="/"
            className="inline-flex items-center rounded-lg border border-border bg-secondary/40 px-3.5 py-2 text-xs font-semibold transition-colors hover:bg-secondary pointer-coarse:min-h-11 pointer-coarse:px-5"
          >
            Browse Discover
          </Link>
        </div>
      ) : (
        <>
          <ul className="grid grid-cols-2 gap-3.5 py-5 sm:grid-cols-3 lg:grid-cols-4">
            {items.map((item) => (
              <li key={item.targetId}>
                {/* Un-starring leaves the card in place, dimmed (§2b), so a
                    mis-tap is instantly reversible — that state is why the card
                    is a client component. */}
                <FavoriteCell
                  href={item.href}
                  title={item.title}
                  subtitle={item.subtitle}
                  imageUrl={item.imageUrl}
                  targetKind={active}
                  targetId={item.targetId}
                />
              </li>
            ))}
          </ul>
          {items.length >= FAVORITES_PER_TAB ? (
            <p className="pb-6 font-mono text-[10px] text-muted-foreground/70">
              Showing your {FAVORITES_PER_TAB} most recent saves.
            </p>
          ) : null}
        </>
      )}
    </Page>
  );
}
