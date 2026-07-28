import type { Metadata } from "next";
import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { listFavorites, FAVORITES_PER_TAB } from "@/lib/community/favorites";
import { FAVORITE_TARGET_KINDS, FAVORITE_TAB_LABELS } from "@/lib/community/types";
import { parseFavoriteTab } from "@/lib/community/validators";
import { FavoriteStar } from "@/components/community/favorite-star";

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
 * tab keeps its own recently-saved order.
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
  const raw = (await props.searchParams).tab;
  const active = parseFavoriteTab(typeof raw === "string" ? raw : undefined);

  // All three tabs, so the counts beside the tab labels are real. Each is one
  // capped index scan of this user's rows joined to its target table — a
  // tombstoned or archived target drops out silently (§5).
  const lists = await Promise.all(FAVORITE_TARGET_KINDS.map((kind) => listFavorites(userId, kind)));
  const byKind = new Map(FAVORITE_TARGET_KINDS.map((kind, i) => [kind, lists[i] ?? []]));
  const items = byKind.get(active) ?? [];

  return (
    <main className="container mx-auto max-w-list py-10">
      <header className="space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">Favorites</h1>
        <p className="text-sm text-muted-foreground">
          Private to you · sorted by recently saved
        </p>
      </header>

      <nav aria-label="Favorite types" className="mt-6 flex gap-1 border-b">
        {FAVORITE_TARGET_KINDS.map((kind) => {
          const selected = kind === active;
          const n = (byKind.get(kind) ?? []).length;
          return (
            <Link
              key={kind}
              href={`/favorites?tab=${kind}`}
              aria-current={selected ? "page" : undefined}
              className={`-mb-px flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
                selected
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {FAVORITE_TAB_LABELS[kind]}
              {n > 0 ? (
                <span className="text-xs tabular-nums text-muted-foreground/70">{n}</span>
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
          <span
            aria-hidden
            className="flex h-14 w-14 items-center justify-center rounded-md border-2 border-dashed border-border text-2xl text-muted-foreground"
          >
            ☆
          </span>
          <div className="space-y-2">
            <p className="text-base font-semibold">Nothing saved yet</p>
            <p className="mx-auto max-w-xs text-sm text-muted-foreground">
              Tap the ☆ star on any character, chat or image to keep it here — privately.
              No one is notified.
            </p>
          </div>
          <Link
            href="/"
            className="rounded-md bg-primary px-3.5 py-2 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Browse Discover
          </Link>
        </div>
      ) : (
        <>
          <ul className="grid grid-cols-2 gap-4 py-6 sm:grid-cols-3 lg:grid-cols-4">
            {items.map((item) => (
              <li key={item.targetId} className="relative">
                <Link
                  href={item.href}
                  className="flex h-full flex-col gap-2 rounded-xl border border-border bg-card p-3 transition-colors hover:bg-secondary/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {item.imageUrl ? (
                    // Content-addressed bytes — no cache-buster needed.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={item.imageUrl}
                      alt=""
                      width={150}
                      height={200}
                      loading="lazy"
                      className="aspect-3/4 w-full rounded-lg border border-border object-cover"
                    />
                  ) : null}
                  <span className="w-full truncate text-sm font-medium">{item.title}</span>
                  {item.subtitle ? (
                    <span className="w-full truncate text-xs text-muted-foreground">
                      {item.subtitle}
                    </span>
                  ) : null}
                </Link>
                {/* Un-starring here leaves the card in place until the next
                    navigation (§2b), so a mis-tap is instantly reversible. */}
                <FavoriteStar
                  className="absolute right-2 top-2"
                  variant="overlay"
                  targetKind={active}
                  targetId={item.targetId}
                  favorited
                  signedIn
                />
              </li>
            ))}
          </ul>
          {items.length >= FAVORITES_PER_TAB ? (
            <p className="pb-6 text-xs text-muted-foreground">
              Showing your {FAVORITES_PER_TAB} most recent saves.
            </p>
          ) : null}
        </>
      )}
    </main>
  );
}
