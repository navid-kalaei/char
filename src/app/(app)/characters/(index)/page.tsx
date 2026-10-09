import { Page, PageTitle } from "@/components/page";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Archive, ArrowRight } from "lucide-react";
import { accountDisplayName, getSession } from "@/lib/auth/current-user";
import { listCharacters } from "@/lib/characters/characters";
import { libraryViewerFor, loadLibraryPage } from "@/lib/characters/library-page";
import { DEFAULT_LIBRARY_SORT, LIBRARY_SORTS, parseLibrarySort } from "@/lib/characters/library-sort";
import { listPersonas } from "@/lib/personas/personas";
import { listIdeas } from "@/lib/characters/creator-store";
import { pickShelfIdeas, type ShelfPreview } from "@/lib/characters/idea-shelf";
import {
  CHARACTERS_PATH,
  IDEA_NEW_PATH,
  CHAT_IMPORT_PATH,
  creatorIdeaCastUrl,
  creatorIdeasUrl,
} from "@/lib/app-urls";
import { firstValue, withParam } from "@/lib/url-params";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { nowMs } from "@/lib/now";
import { applyTemplating } from "@/lib/prompts/templating";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FilterChip } from "@/components/community/filter-chip";
import { CharacterPortrait } from "@/components/character-portrait";
import { CastAvatars } from "@/components/creator/cast-avatars";
import { CharacterActions } from "@/components/character-actions";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DiscordNudge } from "@/components/discord-nudge";
import { LibraryGrid } from "./library-grid";

export const dynamic = "force-dynamic";

// Grid sorts are plain `?sort=` LINKS (the FilterChip pattern from /i): server
// state, so a sort survives reloads and shared URLs. The list itself lives in
// `lib/characters/library-sort.ts`, shared with the API and the client grid.

/**
 * `?status=` — archived is a LIFECYCLE FILTER of one collection, not a sibling
 * resource (§11.1/§15.4). It used to be `/characters/archived`, which claimed a
 * child slot in the collection for a state of its members. The counter-argument
 * (different row actions: restore/delete) describes row state, not a different
 * collection — `/admin/moderation?status=` already models the same shape.
 */
const STATUSES = ["active", "archived"] as const;
type CharacterStatus = (typeof STATUSES)[number];

function parseStatus(raw: string | undefined): CharacterStatus {
  return STATUSES.find((s) => s === raw) ?? "active";
}

/** The `?status=archived` view's own URL — also where its empty state returns. */
const ARCHIVED_PATH = withParam(CHARACTERS_PATH, "status", "archived");

/**
 * The creator's casts (design §05b), as a capped PREVIEW of the /ideas shelf.
 *
 * The idea is the shelf — every character remembers the sentence it came from
 * (its lineage root), so this is a group-by, not new state. It used to list
 * every idea as a full row, which grew without bound above the grid it mostly
 * duplicates; now it shows `pickShelfIdeas`' newest few and "See all" hands off to /ideas, where the priced ＋ more lives. No
 * money is spent from this page.
 *
 * The whole card is ONE link to the cast grid — so a stalled cast reads as a
 * label, not a nested "retry" link (an <a> in an <a> is invalid markup); the
 * cast page is where retry lives.
 */
function CastShelf({ shelf }: { shelf: ShelfPreview }) {
  if (shelf.total === 0) return null;
  return (
    <section className="mb-8">
      <div className="mb-3 flex items-baseline gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Your casts
        </h2>
        <Link
          href={creatorIdeasUrl()}
          className="ml-auto inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          See all {shelf.total}
          <ArrowRight aria-hidden className="h-3 w-3" />
        </Link>
      </div>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {shelf.shown.map((idea) => (
          <li key={idea.ref}>
            <Link
              href={creatorIdeaCastUrl(idea.ref)}
              className="group block h-full focus-visible:outline-hidden"
            >
              <Card className="flex h-full flex-row items-start gap-3 p-3 transition-[translate,box-shadow,border-color] group-hover:-translate-y-0.5 group-hover:border-ring group-hover:shadow-lg group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background">
                <CastAvatars paths={idea.castAvatars} />
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 break-words text-sm font-medium text-foreground/90">
                    {idea.text ? (
                      <>“{idea.text}”</>
                    ) : (
                      <span className="italic text-muted-foreground">
                        pure inspiration — no words
                      </span>
                    )}
                  </p>
                  {/* Same meta line as the /ideas row it previews. */}
                  <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                    Cast of {idea.castCount} ·{" "}
                    {idea.stalledCount > 0 ? (
                      <span className="text-destructive">{idea.stalledCount} stalled</span>
                    ) : idea.buildingCount > 0 ? (
                      <span className="text-warning">{idea.buildingCount} building</span>
                    ) : (
                      <>{idea.readyCount} ready</>
                    )}
                  </p>
                </div>
              </Card>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

// /characters is the user's personal roster: everything they own — created,
// imported, and saved-from-public — in one grid. Discover (`/`) is for
// acquiring new public characters; this is where the user comes to chat with
// the ones that are already theirs. (It was `/library` until the URL redesign:
// a collection index has to share its members' namespace — §13.)
export default async function CharactersPage(props: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const searchParams = await props.searchParams;
  const sort = parseLibrarySort(firstValue(searchParams.sort));
  const status = parseStatus(firstValue(searchParams.status));
  const session = await getSession();
  if (!session?.user) redirect("/login");
  const userId = session.user.id;

  // The archived view needs neither the chat history, the publish state nor the
  // idea rows — none of it renders — so it takes its own cheap path.
  if (status === "archived") return <ArchivedGrid userId={userId} />;

  // The grid is sorted, filtered and paged in SQL (mobile M-24): this renders
  // its first page, "Show more" reads the rest from `GET /api/characters`.
  // Admin curation is decided inside `libraryViewerFor` (isActiveAdmin), so
  // non-admins never receive the admin state.
  const [first, ideas] = await Promise.all([
    libraryViewerFor(session.user).then((viewer) =>
      loadLibraryPage(viewer, sort, { offset: 0, limit: LIST_PAGE_SIZE }),
    ),
    // The idea rows: with birth-at-ready the grid holds only FINISHED
    // characters (the library excludes unborn lineages), so an in-flight
    // build's only face here is its idea's card — which is why every idea with
    // a cast qualifies (not just multi-member ones).
    listIdeas(userId),
  ]);
  const shelf = pickShelfIdeas(ideas);

  return (
    <Page>
      <header className="mb-5 flex items-start justify-between gap-4 sm:mb-8">
        <div>
          <PageTitle>My characters</PageTitle>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Your own characters — created, imported, and saved from the library.
            Pick one to start or continue chatting.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {first.archivedCount > 0 ? (
            <Link href={ARCHIVED_PATH} className={buttonVariants({ variant: "outline", size: "sm" })}>
                <Archive className="mr-1.5 h-4 w-4" />
                Archived ({first.archivedCount})
            </Link>
          ) : null}
          {/* Desktop only: below lg the tab bar's centre "+" is the create door
              (as on Discover), and beside the title it squeezed the summary
              into four short lines on a phone. */}
          <Link href={IDEA_NEW_PATH} className={cn(buttonVariants({ size: "sm" }), "hidden lg:inline-flex")}>+ Create a character</Link>
        </div>
      </header>

      {first.total === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
          <p className="mb-4 text-muted-foreground">
            No characters yet — create one with AI, import a card, or save one
            from Discover.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Link href={IDEA_NEW_PATH} className={buttonVariants()}>+ Create a character</Link>
            <Link href={CHAT_IMPORT_PATH} className={buttonVariants({ variant: "outline" })}>Import a card</Link>
            <Link href="/" className={buttonVariants({ variant: "ghost" })}>Browse Discover</Link>
          </div>
          <DiscordNudge context="empty_state" className="mx-auto mt-6 max-w-md" />
        </div>
      ) : (
        <>
          <CastShelf shelf={shelf} />
          {/* The heading now always renders: it anchors the sort chips, which
              are plain links carrying server state (see LIBRARY_SORTS). */}
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              All characters
            </h2>
            <nav aria-label="Sort characters" className="flex gap-2">
              {LIBRARY_SORTS.map((s) => (
                <FilterChip
                  key={s.key}
                  href={withParam(CHARACTERS_PATH, "sort", s.key === DEFAULT_LIBRARY_SORT ? null : s.key)}
                  active={s.key === sort}
                >
                  {s.label}
                </FilterChip>
              ))}
            </nav>
          </div>
          <LibraryGrid
            first={{ items: first.items, total: first.total }}
            sort={sort}
            stamp={nowMs()}
          />
        </>
      )}
    </Page>
  );
}

/**
 * `/characters?status=archived` — the same collection, filtered to its archived
 * members (§15.4). Its rows differ (restore / delete instead of chat / publish),
 * which is row STATE, not a different resource, so it is a branch of this page
 * rather than the `/characters/archived` sibling it used to be.
 */
async function ArchivedGrid({ userId }: { userId: string }) {
  const [characters, personaStore, accountName] = await Promise.all([
    listCharacters(userId),
    listPersonas(userId),
    accountDisplayName(userId),
  ]);
  const activePersona =
    personaStore.personas.find((p) => p.id === personaStore.activeId) ?? null;
  const userName = resolveUserName(activePersona?.name, accountName);
  const archived = characters.filter((c) => c.archived);

  return (
    <Page>
      <header className="mb-5 space-y-1 border-b pb-4 sm:mb-8 sm:pb-6">
        <PageTitle>Archived characters</PageTitle>
        <p className="text-sm text-muted-foreground">
          Archived characters are hidden from your library but fully intact. Restore
          one to bring it back, or delete it permanently.
        </p>
      </header>

      {archived.length === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
          <p className="mb-4 text-muted-foreground">Nothing archived.</p>
          <Link href={CHARACTERS_PATH} className={buttonVariants({ variant: "outline" })}>Back to my characters</Link>
        </div>
      ) : (
        // Two per row on a phone, like the main grid (M-17); Restore / Delete
        // stack full-width there, since side by side they need ~200px.
        <ul className="grid grid-cols-2 gap-3 sm:gap-6 lg:grid-cols-3 xl:grid-cols-4">
          {archived.map((c) => {
            const blurb = applyTemplating(
              c.summary.blurb || c.shortDescription,
              c.name,
              userName
            );
            return (
              <li key={c.id}>
                <Card className="flex h-full flex-col overflow-hidden">
                  <CharacterPortrait
                    src={c.avatarPath}
                    name={c.name}
                    fallback={c.name.slice(0, 2).toUpperCase()}
                    className="aspect-3/4 w-full opacity-70"
                  />
                  <CardHeader className="gap-0.5 pb-2 pt-4 max-sm:p-3 max-sm:pb-2">
                    <CardTitle className="text-sm max-sm:line-clamp-2 sm:truncate sm:text-lg">{c.name}</CardTitle>
                  </CardHeader>
                  <CardContent className="flex flex-1 flex-col gap-3 pt-0 max-sm:px-3 max-sm:pb-3">
                    {blurb ? (
                      <p className="line-clamp-2 text-sm leading-relaxed text-muted-foreground max-sm:hidden">
                        {blurb}
                      </p>
                    ) : null}
                    <div className="mt-auto pt-2 max-sm:pt-0">
                      <CharacterActions
                        characterRef={c.id}
                        name={c.name}
                        archived
                        layout="inline"
                        className="max-sm:flex-col max-sm:items-stretch"
                      />
                    </div>
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </Page>
  );
}
