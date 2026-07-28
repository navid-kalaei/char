import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { notFound, permanentRedirect } from "next/navigation";
import { getSession } from "@/lib/auth/current-user";
import {
  getPublishedCharacterRow,
  listCharacterVersions,
  type PublishedCharacterRow,
} from "@/lib/characters/published-catalog";
import { getCard } from "@/lib/characters/character-store";
import { publicCardToCharacter, type Character } from "@/lib/characters/characters";
import { attributionUsers } from "@/lib/community/profiles";
import { readReactions } from "@/lib/community/reactions";
import { listPublishedChatsForCharacter } from "@/lib/community/published-chats";
import {
  familyStats,
  lineageAncestors,
  listRemixes,
  LINEAGE_VISIBLE,
} from "@/lib/community/remix";
import { characterUrl, publishedChatUrl, slugify, startChatUrl } from "@/lib/community/urls";
import { PUBLISHED_CHAT_SORTS, PUBLISHED_CHAT_SORT_LABELS } from "@/lib/community/types";
import { parseCommentSort, parsePublishedChatSort } from "@/lib/community/validators";
import { assertNever } from "@/lib/utils";
import { PublicShell } from "@/components/public-shell";
import { TrackEntityView } from "@/components/community/track-entity-view";
import { AttributionChip, type Attribution } from "@/components/community/attribution-chip";
import { Tombstone } from "@/components/community/tombstone";
import { ReactionBar } from "@/components/community/reaction-bar";
import { RemixBadge } from "@/components/community/remix-badge";
import { RemixCta } from "@/components/community/remix-character";
import { ReportMenu } from "@/components/community/report-modal";
import { Comments } from "@/components/community/comments";

/**
 * The public character page — `/c/[id]` (community §3.1/§7, character wireframe
 * §01–§03), on the slice-1b public-page template: (public) route group (18+
 * lockout → onboarding gates + the root ConsentGate overlay inherited), ALL
 * content server-rendered (§8.1 — this is the long-tail text that ranks),
 * id-canonical metadata, TrackEntityView.
 *
 * It is the anchor surface: the wireframe's whole reading order exists to get a
 * visitor into a chat within ten seconds, so identity + Start chat come first and
 * the archival material (versions) comes last.
 *
 * Slice 5a builds hero → about → public chats → versions → comments. Deliberately
 * ABSENT rather than stubbed: the gallery and message highlights (5c), and the
 * remix CTA, remix badge and lineage shelf (5b) — an empty section that can't be
 * filled yet teaches nothing and reads as broken.
 */

export const dynamic = "force-dynamic";

type PageProps = {
  params: Promise<{ id: string; slug?: string[] }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

/** The published row, INCLUDING tombstoned ones (the page renders their stub). */
const resolveCharacter = cache(async (rawParam: string): Promise<PublishedCharacterRow | null> => {
  let raw: string;
  try {
    raw = decodeURIComponent(rawParam);
  } catch {
    return null; // crawler garbage must 404, not URIError into a 500
  }
  return getPublishedCharacterRow(raw);
});

/** The card a live publication currently points at, as a display Character. */
const resolveCard = cache(async (row: PublishedCharacterRow): Promise<Character | null> => {
  const record = await getCard(row.cardId);
  if (!record) return null;
  return publicCardToCharacter(record, {
    publicId: row.publicId,
    tagsOverride: row.tagsOverride,
    publishedAt: row.publishedAt,
  });
});

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const { id } = await props.params;
  const row = await resolveCharacter(id);
  // notFound() HERE, not only in the page body — the public-page template's
  // streaming rule (community-profile.md): the status line must be decided
  // before the first flush.
  if (!row || row.archived) notFound();
  if (row.removedKind !== null) {
    // §8.1: tombstones are the thin-content noindex case.
    return {
      title: "Removed character · Char",
      robots: { index: false },
      alternates: { canonical: characterUrl(row.publicId) },
    };
  }
  const character = await resolveCard(row);
  if (!character) notFound();
  const blurb = character.shortDescription || character.summary.blurb || character.description;
  return {
    title: `${character.name} — Character · Char`,
    description: blurb.length > 160 ? `${blurb.slice(0, 157)}…` : blurb,
    alternates: { canonical: characterUrl(row.publicId, character.name) },
  };
}

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric" });
const DATE_FORMAT_FULL = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const NUMBER_FORMAT = new Intl.NumberFormat("en-US", { notation: "compact" });

export default async function CharacterPage(props: PageProps) {
  const { id, slug } = await props.params;
  const row = await resolveCharacter(id);
  // An admin-ARCHIVED row 404s rather than rendering a stub: unpublishing
  // predates the tombstone contract (§3.1 — it is retired as an action) and was
  // never announced to anyone, so there is no chain to keep a link in.
  if (!row || row.archived) notFound();

  if (row.removedKind !== null) {
    return <TombstonedCharacter row={row} removedKind={row.removedKind} />;
  }

  const character = await resolveCard(row);
  if (!character) notFound();

  // §7.1 canonical slug: a pure function of the CURRENT name (a rename moves the
  // canonical; old links 308 here). Query params ride through untouched.
  const expectedSlug = slugify(character.name);
  const givenSlug = (slug ?? []).join("/");
  const canonicalPath = characterUrl(row.publicId, character.name);
  const searchParams = await props.searchParams;
  if (givenSlug !== expectedSlug) permanentRedirect(canonicalPath + queryString(searchParams));

  const chatSort = parsePublishedChatSort(firstValue(searchParams.t));
  const commentSort = parseCommentSort(firstValue(searchParams.c));

  const [versions, creators, session] = await Promise.all([
    listCharacterVersions(row.publicId),
    attributionUsers([row.sourceUserId]),
    getSession(),
  ]);
  const viewerId = session?.user?.id ?? null;

  const [reactions, chats, ancestors, remixes, family] = await Promise.all([
    // Keyed to the CHARACTER, not the version being viewed — same rule as the
    // persona page: a version is a lens on one published thing, and splitting
    // the ranking currency across a timeline nobody browses would fragment it.
    readReactions({ kind: "character", id: row.publicId }, viewerId),
    listPublishedChatsForCharacter(row.publicId, chatSort),
    // Slice 5b (H4): the cross-user tree, distinct from the version history
    // below it (which is this creator's own edits over time).
    lineageAncestors(row.publicId),
    listRemixes(row.publicId),
    familyStats([row.publicId]),
  ]);
  // ONE batch lookup for every identity this page renders: story publishers, the
  // remix creators in the shelf, and the original's creator for the badge.
  const others = await attributionUsers([
    ...chats.map((c) => c.publisherUserId).filter((cid): cid is string => cid !== null),
    ...remixes.map((r) => r.sourceUserId),
    ...ancestors.map((a) => a.sourceUserId).filter((uid): uid is string => uid !== null),
  ]);
  const chatPublishers = others;
  /** A handle to credit, or null (missing/banned/handle-less → the name-only or
   *  bare form, never a live link to a 404 profile). */
  const handleOf = (userId: string | null): string | null => {
    if (!userId) return null;
    const u = others.get(userId);
    return u && !u.banned ? u.handle : null;
  };
  // The direct parent — the badge's subject. Deeper ancestors only exist to
  // render the chain.
  const remixOf = ancestors[0] ?? null;

  // Same variant mapping as Discover (§3.1/§5): missing or banned → deleted;
  // no handle yet → legacy, name only.
  const creator = creators.get(row.sourceUserId);
  const attribution: Attribution =
    !creator || creator.banned
      ? { kind: "deleted" }
      : !creator.handle
        ? { kind: "legacy", name: creator.name }
        : { kind: "user", name: creator.name, handle: creator.handle };
  const isOwn = viewerId === row.sourceUserId;

  const reactionTotal = Object.values(reactions.counts).reduce((a, b) => a + b, 0);
  const stats = (
    [
      [row.chatStartedCount, row.chatStartedCount === 1 ? "chat" : "chats"],
      [reactionTotal, reactionTotal === 1 ? "reaction" : "reactions"],
      [chats.length, chats.length === 1 ? "published story" : "published stories"],
    ] as Array<[number, string]>
  ).filter(([n]) => n > 0);
  const tagline = character.shortDescription || character.summary.blurb;
  // The wireframe's "About" is a CURATED view, not the raw prompt card: the
  // headline fields render open, and everything prompt-shaped hides behind the
  // native <details> expander (zero JS, and its content is still in the HTML a
  // crawler reads — the §8.1 requirement a client-side accordion would break).
  const aboutSections: Array<[string, string]> = (
    [
      ["Who they are", character.description],
      ["Personality", character.personality],
      ["Scenario", character.scenario],
      ["Example dialogue", character.messageExample],
      ["Creator's notes", character.creatorNotes],
    ] as Array<[string, string | undefined]>
  ).filter((s): s is [string, string] => Boolean(s[1]?.trim()));
  const [firstAbout, ...restAbout] = aboutSections;

  return (
    <PublicShell>
      <TrackEntityView
        entity={{
          entity_kind: "character",
          entity_id: row.publicId,
          entity_name: character.name,
          creator_handle: creator && !creator.banned ? creator.handle : null,
        }}
      />
      <main className="mx-auto w-full max-w-3xl px-4 pb-12 pt-8 lg:px-8">
        {/* ── Hero (wireframe §01): portrait · name · tagline · attribution ·
            tags · stats · Start chat. Everything above the fold. ── */}
        <section className="flex flex-col gap-6 sm:flex-row sm:items-start">
          {/* Plain <img>, not Radix AvatarImage (which renders nothing in SSR):
              a public page's hero must be in the crawlable HTML. Served by the
              public-avatar route, whose gate now accepts any published version. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/public-avatar/${encodeURIComponent(row.cardId)}`}
            alt={`${character.name} portrait`}
            width={192}
            height={256}
            className="mx-auto aspect-3/4 w-40 shrink-0 rounded-xl border border-border object-cover sm:mx-0 sm:w-44"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-3.5">
            <div className="flex flex-col gap-1.5">
              {/* H3: the remix badge sits ABOVE the name (wireframe §01) and is
                  non-optional — it is the credit the original creator was
                  promised, and the funnel back up the chain. */}
              {remixOf ? (
                <RemixBadge
                  className="self-start"
                  source={{
                    name: remixOf.name,
                    url: remixOf.url,
                    handle: handleOf(remixOf.sourceUserId),
                  }}
                />
              ) : null}
              <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
                <h1 className="min-w-0 flex-1 text-2xl font-semibold -tracking-[0.02em]">
                  {character.name}
                </h1>
                {/* The quiet ⋯ (wireframe §01): "everything public carries a ⋯ →
                    Report". Own content isn't reportable by its author. */}
                {!isOwn ? (
                  <ReportMenu
                    targetKind="character"
                    targetId={row.publicId}
                    targetLabel="character"
                    signedIn={!!viewerId}
                    returnTo={canonicalPath}
                  />
                ) : null}
              </div>
              {tagline ? (
                <p className="text-[15px] leading-relaxed text-muted-foreground">{tagline}</p>
              ) : null}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[11px] uppercase tracking-wide text-muted-foreground/70">
                created by
              </span>
              <AttributionChip attribution={attribution} size="compact" />
            </div>

            {character.tags.length ? (
              <ul className="flex flex-wrap gap-1.5">
                {/* Tags are plain chips in 5a — clickable tag browse is /t/[tag],
                    slice 6. A link to a route that doesn't exist is worse than
                    no link. */}
                {character.tags.slice(0, 12).map((t) => (
                  <li
                    key={t}
                    className="rounded-full border border-primary/20 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium leading-5 text-primary"
                  >
                    {t}
                  </li>
                ))}
                {character.tags.length > 12 ? (
                  <li className="px-1 text-[11px] leading-5 text-muted-foreground">
                    +{character.tags.length - 12} more
                  </li>
                ) : null}
              </ul>
            ) : null}

            {/* Stats. Two rules, both from the wireframe:
                • `view_count` is never shown — it reads 0 until slice 6 ships
                  counting, and a "0 views" that is really "not measured yet" is
                  worse than an absent stat;
                • a zero is DROPPED, and an all-zero row disappears entirely. A
                  freshly published character would otherwise lead with three
                  zeros, which §03 calls out as reading broken rather than new;
                  the empty sections below already teach the next action. */}
            {stats.length > 0 ? (
              <dl className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-sm">
                {stats.map(([n, label]) => (
                  <Stat key={label} n={n} label={label} />
                ))}
                {versions.length > 1 ? (
                  <span className="text-[11px] text-muted-foreground/60">
                    aggregated across every version
                  </span>
                ) : null}
              </dl>
            ) : null}

            <div className="flex flex-col gap-3 pt-0.5 sm:flex-row sm:items-center">
              <Link
                href={startChatUrl(row.publicId)}
                className="inline-flex h-11 items-center justify-center rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              >
                Start chat →
              </Link>
              {/* Secondary, quiet, never competing with Start chat (wireframe
                  §01 annotation) — but always present: any public character is
                  remixable (decision 7 / H1). */}
              <RemixCta
                publicId={row.publicId}
                characterName={character.name}
                currentSeq={row.currentSeq}
                signedIn={!!viewerId}
                returnTo={canonicalPath}
              />
              <ReactionBar
                targetKind="character"
                targetId={row.publicId}
                counts={reactions.counts}
                mine={reactions.mine}
                signedIn={!!viewerId}
                returnTo={canonicalPath}
              />
            </div>
            {isOwn ? (
              <Link
                href={`/characters/${encodeURIComponent(row.sourceLineageId)}/edit`}
                className="self-start text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                This is yours — edit character →
              </Link>
            ) : null}
          </div>
        </section>

        {/* ── About (wireframe §01: curated, expandable) ── */}
        {firstAbout ? (
          <section className="mt-10 border-t pt-6">
            <h2 className="mb-3 text-sm font-semibold">About</h2>
            <AboutBlock heading={firstAbout[0]} body={firstAbout[1]} />
            {restAbout.length ? (
              <details className="group mt-3">
                <summary className="cursor-pointer list-none text-xs font-medium text-muted-foreground underline underline-offset-4 hover:text-foreground">
                  Expand full description
                  <span aria-hidden className="ml-1 inline-block group-open:hidden">
                    ⌄
                  </span>
                  <span aria-hidden className="ml-1 hidden group-open:inline-block">
                    ⌃
                  </span>
                </summary>
                <div className="mt-4 flex flex-col gap-5">
                  {restAbout.map(([heading, body]) => (
                    <AboutBlock key={heading} heading={heading} body={body} />
                  ))}
                </div>
              </details>
            ) : null}
          </section>
        ) : null}

        {/* ── Public chats shelf (wireframe §01). Anonymous stories are INCLUDED
            (a content shelf, not an identity join) and render handle-less. ── */}
        <section id="stories" className="mt-10 border-t pt-6">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold">
              Public chats{" "}
              <span className="ml-0.5 font-normal tabular-nums text-muted-foreground">
                {chats.length}
              </span>
            </h2>
            <div className="ml-auto flex items-center gap-1" role="group" aria-label="Sort stories">
              {PUBLISHED_CHAT_SORTS.map((s) => (
                <Link
                  key={s}
                  href={`${canonicalPath}${s === "top" ? "" : `?t=${s}`}#stories`}
                  scroll={false}
                  aria-current={s === chatSort ? "true" : undefined}
                  className={
                    s === chatSort
                      ? "rounded-full border border-primary/50 bg-primary/10 px-2.5 py-1 text-[11px] font-semibold"
                      : "rounded-full border border-border px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-secondary"
                  }
                >
                  {PUBLISHED_CHAT_SORT_LABELS[s]}
                </Link>
              ))}
            </div>
          </div>
          {chats.length === 0 ? (
            // Wireframe §03: the empty state doubles as a funnel back to the
            // primary action.
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center">
              <span
                aria-hidden
                className="flex h-11 w-11 items-center justify-center rounded-xl border-[1.5px] border-dashed border-border text-lg text-muted-foreground/50"
              >
                ◱
              </span>
              <div className="flex flex-col items-center gap-1">
                <p className="text-sm font-semibold text-muted-foreground">
                  No published chats featuring {character.name} yet
                </p>
                <p className="max-w-xs text-xs leading-relaxed text-muted-foreground/70">
                  Your story could be the first.
                </p>
              </div>
              <Link
                href={startChatUrl(row.publicId)}
                className="rounded-lg border border-border px-3.5 py-2 text-xs font-medium transition-colors hover:bg-secondary"
              >
                Start chat →
              </Link>
            </div>
          ) : (
            <ul className="flex flex-col gap-2.5">
              {chats.map((c) => {
                const publisher = c.publisherUserId
                  ? chatPublishers.get(c.publisherUserId)
                  : undefined;
                const by =
                  publisher && !publisher.banned && publisher.handle
                    ? `@${publisher.handle}`
                    : "Anonymous";
                return (
                  <li key={c.publicId}>
                    <Link
                      href={publishedChatUrl(c.publicId, c.title)}
                      className="flex items-center gap-3 rounded-xl border border-border px-4 py-3 transition-colors hover:bg-secondary/40"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold">{c.title}</p>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">
                          {by}
                          {` · ${c.messageCount} ${c.messageCount === 1 ? "message" : "messages"}`}
                          {c.forkCount > 0
                            ? ` · ⑂ ${c.forkCount} ${c.forkCount === 1 ? "fork" : "forks"}`
                            : ""}
                        </p>
                      </div>
                      <span aria-hidden className="text-muted-foreground/50">
                        ›
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* ── Version history (wireframe §01/§03: every version chattable, the
            single-version case collapses to one row with no timeline rail). ── */}
        <section className="mt-10 border-t pt-6">
          <div className="mb-4 flex items-baseline gap-2.5">
            <h2 className="text-sm font-semibold">Version history</h2>
            <span className="text-xs text-muted-foreground">
              {versions.length === 1
                ? "one version so far"
                : `${versions.length} versions · every one chattable`}
            </span>
          </div>
          <ol className="flex flex-col">
            {versions.map((v, i) => {
              const isCurrent = v.seq === row.currentSeq;
              return (
                <li key={v.seq} className="flex gap-3.5">
                  {versions.length > 1 ? (
                    <div aria-hidden className="flex w-4 flex-col items-center">
                      <span
                        className={
                          isCurrent
                            ? "mt-1 h-3 w-3 rounded-full bg-primary"
                            : "mt-1 h-3 w-3 rounded-full border-2 border-border bg-background"
                        }
                      />
                      {i < versions.length - 1 ? <span className="w-px flex-1 bg-border" /> : null}
                    </div>
                  ) : null}
                  <div className="flex-1 pb-4">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className={isCurrent ? "font-semibold" : "font-medium text-muted-foreground"}>
                        v{v.seq}
                      </span>
                      {isCurrent ? (
                        <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
                          Current
                        </span>
                      ) : null}
                      <span className="text-xs text-muted-foreground/70">
                        {DATE_FORMAT_FULL.format(new Date(v.publishedAt))}
                      </span>
                      {/* §03: with one version "Chat with this version" is
                          redundant — Start chat already covers it. */}
                      {!isCurrent ? (
                        <Link
                          href={startChatUrl(row.publicId, v.seq)}
                          className="text-xs font-medium underline underline-offset-4 hover:text-foreground"
                        >
                          Chat with this version →
                        </Link>
                      ) : versions.length > 1 ? (
                        <span className="text-[11px] text-muted-foreground/70">
                          Start chat uses this one
                        </span>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
          <p className="text-[11px] leading-relaxed text-muted-foreground/60">
            Published {DATE_FORMAT.format(new Date(row.publishedAt))}. Every published version stays
            frozen and chattable — updating a character never changes anyone&apos;s existing chats.
          </p>
        </section>

        {/* ── Lineage & remixes (wireframe §01, H4/H5) — the CROSS-USER tree,
            deliberately distinct from the version history above it (one
            creator's own edits). Absent entirely when this character is neither
            a remix nor remixed: an empty family tree teaches nothing. ── */}
        {remixOf || remixes.length > 0 ? (
          <section className="mt-10 border-t pt-6">
            <div className="mb-4 flex flex-wrap items-baseline gap-2.5">
              <h2 className="text-sm font-semibold">Lineage &amp; remixes</h2>
              <span className="text-xs text-muted-foreground">
                the cross-user tree — separate from this character&rsquo;s own versions
              </span>
            </div>

            {remixOf ? (
              <ol className="mb-6 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">
                {/* Origin and parent ALWAYS show; a deep chain collapses in the
                    middle (H4). `ancestors` is nearest-parent-first, so the
                    origin is its last entry. */}
                {(() => {
                  const origin = ancestors[ancestors.length - 1];
                  const hidden = Math.max(0, ancestors.length - LINEAGE_VISIBLE);
                  const showOrigin = origin && origin !== remixOf;
                  return (
                    <>
                      {showOrigin ? (
                        <>
                          <ChainNode label="origin" name={origin.name} href={origin.url} />
                          <Arrow />
                          {hidden > 0 ? (
                            <>
                              <span className="rounded-full border border-dashed border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                                via {hidden} {hidden === 1 ? "remix" : "remixes"}
                              </span>
                              <Arrow />
                            </>
                          ) : null}
                        </>
                      ) : null}
                      <ChainNode
                        label="remix of"
                        name={`${remixOf.name} · v${remixOf.seq}`}
                        href={remixOf.url}
                      />
                      <Arrow />
                      <ChainNode label="this" name={character.name} />
                    </>
                  );
                })()}
              </ol>
            ) : null}

            {remixes.length > 0 ? (
              <>
                <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <h3 className="text-sm font-semibold">Remixes of {character.name}</h3>
                  {/* Template strings, not `{expr}` between text: adjacent JSX
                      text nodes SSR with a <!-- --> separator, so "remixed 3×"
                      reaches the HTML in three pieces (the same trap the
                      `@{handle}` chips hit). */}
                  <span className="text-xs text-muted-foreground">
                    {`remixed ${family.remixes}×`}
                  </span>
                  {/* H5: the original creator's number. Chats across the WHOLE
                      family, this character included — "look what I started". */}
                  {family.chats > 0 ? (
                    <span className="text-xs text-muted-foreground/70">
                      {`· ${NUMBER_FORMAT.format(family.chats)} chats across the family`}
                    </span>
                  ) : null}
                </div>
                <ul className="flex flex-col gap-2.5">
                  {remixes.map((r) => {
                    const handle = handleOf(r.sourceUserId);
                    return (
                      <li key={r.publicId}>
                        <Link
                          href={r.url}
                          className="flex items-center gap-3 rounded-xl border border-border px-4 py-3 transition-colors hover:bg-secondary/40"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={`/api/public-avatar/${encodeURIComponent(r.cardId)}`}
                            alt=""
                            width={36}
                            height={48}
                            className="h-12 w-9 shrink-0 rounded-md border border-border object-cover"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold">
                              <span aria-hidden className="mr-1 text-muted-foreground">
                                ↗
                              </span>
                              {r.name}
                            </p>
                            <p className="mt-0.5 truncate text-xs text-muted-foreground">
                              {handle ? `@${handle}` : "a Char creator"}
                              {r.chatStartedCount > 0
                                ? ` · ${NUMBER_FORMAT.format(r.chatStartedCount)} ${
                                    r.chatStartedCount === 1 ? "chat" : "chats"
                                  }`
                                : ""}
                            </p>
                          </div>
                          <span aria-hidden className="text-muted-foreground/50">
                            ›
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
                {family.remixes > remixes.length ? (
                  <p className="mt-2.5 text-[11px] text-muted-foreground/70">
                    {`Showing the ${remixes.length} most-chatted of ${family.remixes}.`}
                  </p>
                ) : null}
              </>
            ) : null}
          </section>
        ) : null}

        {/* ── Comments: the shared component's third mount, `character` kind. ── */}
        <Comments
          targetKind="character"
          targetId={row.publicId}
          sort={commentSort}
          viewerId={viewerId}
          basePath={canonicalPath}
        />
      </main>
    </PublicShell>
  );
}

function Stat({ n, label }: { n: number; label: string }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <dt className="sr-only">{label}</dt>
      <dd className="text-base font-semibold tabular-nums">{NUMBER_FORMAT.format(n)}</dd>
      <span aria-hidden className="text-xs text-muted-foreground">
        {label}
      </span>
    </div>
  );
}

/** One node of the H4 lineage chain: a labelled name, linked when it has a page. */
function ChainNode({ label, name, href }: { label: string; name: string; href?: string }) {
  const body = (
    <>
      <span className="text-[10px] uppercase tracking-wide text-muted-foreground/70">{label}</span>
      <span className="truncate font-medium">{name}</span>
    </>
  );
  return (
    <li className="min-w-0">
      {href ? (
        <Link
          href={href}
          className="flex min-w-0 items-baseline gap-1.5 rounded-full border border-border px-2.5 py-1 transition-colors hover:bg-secondary"
        >
          {body}
        </Link>
      ) : (
        <span className="flex min-w-0 items-baseline gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-1">
          {body}
        </span>
      )}
    </li>
  );
}

function Arrow() {
  return (
    <li aria-hidden className="text-muted-foreground/50">
      →
    </li>
  );
}

function AboutBlock({ heading, body }: { heading: string; body: string }) {
  return (
    <div>
      <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground/70">
        {heading}
      </h3>
      <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-foreground/90">{body}</p>
    </div>
  );
}

function firstValue(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/** Carry the two sort params through the slug 308 — losing them would bounce a
 *  reader who switched sort back to the default view. */
function queryString(sp: { [key: string]: string | string[] | undefined }): string {
  const params = new URLSearchParams();
  for (const key of ["t", "c"] as const) {
    const value = firstValue(sp[key]);
    if (value !== undefined) params.set(key, value);
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

/** Wireframe §01's tombstone treatment. Author/account removals keep the
 *  attributed chip; a moderation removal scrubs it (§5). */
async function TombstonedCharacter({
  row,
  removedKind,
}: {
  row: PublishedCharacterRow;
  removedKind: NonNullable<PublishedCharacterRow["removedKind"]>;
}) {
  let title: string;
  let detail: string;
  let showChip: boolean;
  switch (removedKind) {
    case "author":
      title = "This character was deleted by its creator";
      detail =
        "The character is gone. This record stays so published stories and forks that used it keep working.";
      showChip = true;
      break;
    case "account":
      title = "This character's creator deleted their account";
      detail =
        "The character is gone with it. This record stays so published stories and forks that used it keep working.";
      showChip = true;
      break;
    case "moderation":
      title = "Removed by moderation";
      detail = "This character violated the content guidelines and was removed.";
      showChip = false;
      break;
    default:
      return assertNever(removedKind);
  }

  let attribution: Attribution | null = null;
  if (showChip) {
    const creators = await attributionUsers([row.sourceUserId]);
    const creator = creators.get(row.sourceUserId);
    attribution =
      !creator || creator.banned
        ? { kind: "deleted" }
        : !creator.handle
          ? { kind: "legacy", name: creator.name }
          : { kind: "user", name: creator.name, handle: creator.handle };
  }

  return (
    <PublicShell>
      <main className="mx-auto w-full max-w-2xl px-4 pb-12 pt-10 lg:px-8">
        <Tombstone title={title} detail={detail}>
          {attribution ? (
            <div className="rounded-lg border border-border bg-background px-3.5 py-2">
              <AttributionChip attribution={attribution} size="compact" />
            </div>
          ) : null}
        </Tombstone>
      </main>
    </PublicShell>
  );
}
