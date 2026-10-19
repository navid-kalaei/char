import type { Metadata } from "next";
import { personaEditorUrl } from "@/lib/app-urls";
import Link from "next/link";
import { cache } from "react";
import { notFound } from "next/navigation";
import { redirectToCanonical } from "@/lib/community/canonical";
import { firstValue, withParam } from "@/lib/url-params";
import { prefetchSession } from "@/lib/auth/current-user";
import {
  getPublishedPersona,
  getVersionContent,
  listVersionMeta,
  type PublishedPersonaRow,
} from "@/lib/community/published-personas";
import { attributionUsers } from "@/lib/community/profiles";
import { readReactions } from "@/lib/community/reactions";
import { existingCopyOf } from "@/lib/community/persona-copies";
import { getPersonaById } from "@/lib/personas/personas";
import {
  countPublishedChatsForPersona,
  listPublishedChatsForPersona,
} from "@/lib/community/published-chats";
import { liveCardIdsFor } from "@/lib/characters/published-catalog";
import { PUBLISHED_CHAT_SORTS, PUBLISHED_CHAT_SORT_LABELS } from "@/lib/community/types";
import { parsePublishedChatSort } from "@/lib/community/validators";
import { ogImageUrl, personaUrl, publishedChatUrl, slugify } from "@/lib/community/urls";
import { ogMetadata } from "@/lib/community/og";
import type { EntityViewProps } from "@/lib/community/analytics";
import { ShareSheet } from "@/components/community/share-sheet";
import { assertNever } from "@/lib/utils";
import { PublicShell } from "@/components/public-shell";
import { TrackEntityView } from "@/components/community/track-entity-view";
import { AttributionChip, type Attribution } from "@/components/community/attribution-chip";
import { Tombstone } from "@/components/community/tombstone";
import { ReactionBar } from "@/components/community/reaction-bar";
import { ReportMenu } from "@/components/community/report-modal";
import { SortSwitch } from "@/components/community/sort-switch";
import { OwnPersonaCta, UsePersonaButton } from "@/components/community/use-persona";
import { publicAvatarApi, publicPersonaAvatarApi } from "@/lib/api-urls";
import { AVATAR_TILE_WIDTH } from "@/lib/images/avatar-sizes";

/**
 * The public persona page — `/p/[id]` (community §3.4/§7, persona wireframe
 * §02/§05), on the slice-1b public-page template: (public) route group (18+
 * lockout → onboarding gates + the root ConsentGate overlay inherited), ALL
 * content server-rendered, id-canonical metadata, TrackEntityView. Reads ONLY
 * `published_*` rows — never the private persona table.
 *
 * The `[[...slug]]` segment is §7.1's decorative slug: resolution is by id
 * alone; a missing/stale/garbled slug 308s to the canonical URL. `?version=N` shows
 * an old frozen version read-only (canonical stays the slugged main URL).
 *
 * Deliberately lighter than a character page. 3b mounts reactions, the report
 * menu and "Use this persona"; slice 4 fills the chats shelf; slice 8 adds the
 * ShareSheet.
 */

export const dynamic = "force-dynamic";

type PageProps = {
  params: Promise<{ id: string; slug?: string[] }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

const resolvePersona = cache(async (rawParam: string): Promise<PublishedPersonaRow | null> => {
  let raw: string;
  try {
    raw = decodeURIComponent(rawParam);
  } catch {
    return null; // crawler garbage must 404, not URIError into a 500
  }
  return getPublishedPersona(raw); // syntax-validates in-process first
});

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const { id } = await props.params;
  const persona = await resolvePersona(id);
  // notFound() HERE, not only in the page body — the public-page template's
  // streaming rule (community-profile.md): the status line must be decided
  // before the first flush.
  if (!persona) notFound();
  if (persona.removedKind !== null) {
    // §8.1: tombstones are the thin-content noindex case, and they carry no
    // name (the content is gone as far as metadata is concerned).
    return {
      title: "Removed persona · Char",
      robots: { index: false },
      alternates: { canonical: personaUrl(persona.publicId) },
    };
  }
  const current = await getVersionContent(persona.publicId, persona.currentSeq);
  if (!current) notFound(); // a live parent always has its current version row
  const blurb = current.description.length > 160
    ? `${current.description.slice(0, 157)}…`
    : current.description;
  return {
    title: `${current.name} — Persona · Char`,
    description: blurb || `${current.name}, a roleplay persona on Char.`,
    alternates: { canonical: personaUrl(persona.publicId, current.name) },
    ...ogMetadata("p", persona.publicId),
  };
}

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric" });
const DATE_FORMAT_FULL = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function versionAvatarPath(publicId: string, seq: number): string {
  return publicPersonaAvatarApi(publicId, seq);
}

export default async function PersonaPage(props: PageProps) {
  // Started here, awaited at the Promise.all below — it depends on none of the
  // resolves in between and used to wait behind all of them.
  const sessionPending = prefetchSession();
  const { id, slug } = await props.params;
  const persona = await resolvePersona(id);
  if (!persona) notFound();

  // ── Tombstone stub (wireframe §05) — renders at any slug, no redirect
  // ceremony for a page whose content is gone. ──
  if (persona.removedKind !== null) {
    return <TombstonedPersona persona={persona} removedKind={persona.removedKind} />;
  }

  const search = await props.searchParams;
  const versionParam = firstValue(search.version);
  // Unknown/garbage `?chats=` falls back to the default rather than 400ing a
  // crawler out of a perfectly good page (the story page's rule).
  const chatSort = parsePublishedChatSort(firstValue(search.chats));
  const requestedSeq = versionParam === undefined ? persona.currentSeq : parseSeq(versionParam);
  if (requestedSeq === null || requestedSeq > persona.currentSeq) notFound();

  const current = await getVersionContent(persona.publicId, persona.currentSeq);
  if (!current) notFound();

  // §7.1 canonical slug: pure function of the CURRENT name (renames move the
  // canonical; old links 308 here).
  const expectedSlug = slugify(current.name);
  const givenSlug = (slug ?? []).join("/");
  // §11.9: the canonical 308 carries the WHOLE query — it used to forward only
  // `?version=` and silently reset the chat shelf's sort.
  if (givenSlug !== expectedSlug) {
    redirectToCanonical(personaUrl(persona.publicId, current.name), search);
  }

  const viewing =
    requestedSeq === persona.currentSeq
      ? current
      : await getVersionContent(persona.publicId, requestedSeq);
  if (!viewing) notFound();
  const isOldVersion = viewing.seq !== persona.currentSeq;

  const [versions, creators, session] = await Promise.all([
    listVersionMeta(persona.publicId),
    attributionUsers(persona.sourceUserId ? [persona.sourceUserId] : []),
    sessionPending,
  ]);

  // Same variant mapping as Discover (§3.1/§5): missing or banned → deleted;
  // no handle yet → legacy, name only.
  const creator = persona.sourceUserId ? creators.get(persona.sourceUserId) : undefined;
  const attribution: Attribution =
    !creator || creator.banned
      ? { kind: "deleted" }
      : !creator.handle
        ? { kind: "legacy", name: creator.name }
        : { kind: "user", name: creator.name, handle: creator.handle, avatarUrl: creator.avatarUrl };

  const isOwn = !!persona.sourceUserId && session?.user?.id === persona.sourceUserId;
  // The owner's edit link needs the private persona's humane URL ref (UUID URLs
  // no longer resolve). Null when the source persona was deleted — the "it's
  // yours" CTA then falls back to the copy CTA below rather than rendering a
  // doorway whose only destination is a 404 (the old `?? sourcePersonaId`
  // fallback linked the uuid, which no page resolves).
  const ownPersonaRef =
    isOwn && session?.user?.id
      ? ((await getPersonaById(session.user.id, persona.sourcePersonaId))?.id ?? null)
      : null;
  const firstPublished = versions.at(-1)?.publishedAt ?? persona.publishedAt;
  const lastPublished = versions[0]?.publishedAt ?? persona.publishedAt;

  // Slice 3b. Reactions are keyed to the PERSONA, not the version being viewed —
  // an old-version view is a lens on the same published thing, so the bar shows
  // the same counts everywhere (splitting them per version would fragment the
  // ranking currency across a timeline nobody browses).
  const viewerId = session?.user?.id ?? null;
  const [reactions, existingCopy, personaChats, personaChatTotal] = await Promise.all([
    readReactions({ kind: "persona", id: persona.publicId }, viewerId),
    // Owners normally get the Edit CTA, but an owner whose PRIVATE copy is gone
    // (ownPersonaRef null) falls back to the visitor button — so their existing
    // public-sourced copy must be looked up for them too.
    viewerId && (!isOwn || !ownPersonaRef)
      ? existingCopyOf(viewerId, persona.publicId)
      : Promise.resolve(null),
    listPublishedChatsForPersona(persona.publicId, chatSort),
    // Open question 22 (closed): the header shows the TRUE total, not the ≤12
    // rows the shelf pages over.
    countPublishedChatsForPersona(persona.publicId),
  ]);
  const [chatPublishers, chatCards] = await Promise.all([
    attributionUsers(
      personaChats.map((c) => c.publisherUserId).filter((id): id is string => id !== null),
    ),
    // §02 draws every shelf card with its character's art. One query for the
    // whole shelf; an archived character just drops its image.
    liveCardIdsFor(personaChats.map((c) => c.characterPublicId)),
  ]);
  const canonicalPath = personaUrl(persona.publicId, current.name);

  // The §9 entity contract, hoisted so TrackEntityView and ShareSheet aggregate
  // on ONE key rather than two hand-built objects (rule 11).
  const entity: EntityViewProps = {
    entity_kind: "persona",
    entity_id: persona.publicId,
    entity_name: current.name,
    creator_handle: creator && !creator.banned ? creator.handle : null,
  };

  return (
    <PublicShell>
      <TrackEntityView entity={entity} />
      {/* pb-24 below sm: the "Use this persona" bar is pinned to the viewport
          there (§02 mobile), so the last section needs room to clear it. */}
      <main className="mx-auto w-full max-w-3xl px-4 pb-24 pt-6 sm:pt-8 sm:pb-12 lg:px-8">
        {isOldVersion ? (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/50 px-4 py-2.5 text-sm">
            <span className="text-muted-foreground">
              Viewing <span className="font-semibold text-foreground">v{viewing.seq}</span> — a
              frozen version from {DATE_FORMAT_FULL.format(new Date(viewing.publishedAt))}.
            </span>
            <Link
              href={personaUrl(persona.publicId, current.name)}
              className="font-medium underline underline-offset-4 hover:text-foreground"
            >
              View current (v{persona.currentSeq})
            </Link>
          </div>
        ) : null}

        {/* ── Header: avatar · name · meta · attribution (wireframe §02) ── */}
        <section className="flex flex-col items-center gap-5 text-center sm:flex-row sm:items-start sm:gap-6 sm:text-left">
          {/* Plain <img> (not Radix AvatarImage, which renders nothing in SSR):
              a public page's hero must be in the crawlable HTML. §10.2 neutral
              state: no provenance-passing avatar → initials. */}
          {viewing.hasAvatar ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={versionAvatarPath(persona.publicId, viewing.seq)}
              alt={`${viewing.name} avatar`}
              width={96}
              height={96}
              className="h-20 w-20 shrink-0 rounded-full border-2 border-border object-cover shadow-xl shadow-black/40 sm:h-24 sm:w-24"
            />
          ) : (
            <span
              aria-hidden
              className="flex h-20 w-20 shrink-0 items-center justify-center rounded-full border-2 border-border bg-primary/15 text-2xl font-semibold text-primary shadow-xl shadow-black/40 sm:h-24 sm:w-24"
            >
              {(viewing.name || "?").slice(0, 2).toUpperCase()}
            </span>
          )}

          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1.5 sm:justify-start">
                <h1 className="min-w-0 truncate text-2xl font-bold -tracking-[0.01em]">
                  {viewing.name}
                </h1>
                {/* Blue, per §02: the kind badge is the same primary family as
                    the "Published" badges (README §Color semantics). */}
                <span className="rounded-md border border-primary/35 bg-primary/12 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.05em] text-primary">
                  Persona
                </span>
                {/* Share (slice 8) sits beside the ⋯ rather than inside it —
                    it is offered to the author too. */}
                <ShareSheet
                  path={canonicalPath}
                  ogPath={ogImageUrl("p", persona.publicId)}
                  title={viewing.name}
                  label="persona"
                  entity={entity}
                  className={isOwn ? "sm:ml-auto" : undefined}
                />
                {/* The quiet ⋯ (wireframe §02): its only item today is "Report
                    persona" — the description is UGC. Own content isn't
                    reportable by its author. */}
                {!isOwn ? (
                  <ReportMenu
                    targetKind="persona"
                    targetId={persona.publicId}
                    targetLabel="persona"
                    signedIn={!!viewerId}
                    returnTo={canonicalPath}
                  />
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground/80">
                Published {DATE_FORMAT.format(new Date(firstPublished))}
                {lastPublished !== firstPublished
                  ? ` · updated ${DATE_FORMAT.format(new Date(lastPublished))}`
                  : ""}
                {" · "}
                <span className="font-medium text-muted-foreground">v{persona.currentSeq}</span>
              </p>
            </div>

            {/* §02: label + identity as ONE bordered unit — the same shape the
                story page's "published by" and the character page's "created
                by" use. */}
            <div className="flex justify-center sm:justify-start">
              <span className="inline-flex items-center gap-2.5 rounded-md border border-border bg-card py-1.5 pl-2 pr-3.5">
                <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground/70">
                  by
                </span>
                <AttributionChip attribution={attribution} size="compact" />
              </span>
            </div>
          </div>
        </section>

        {/* ── Description (the frozen version's) ── */}
        <section className="mt-6">
          {viewing.description ? (
            <p className="whitespace-pre-wrap text-sm leading-[1.65] text-foreground/85">
              {viewing.description}
            </p>
          ) : (
            <p className="text-sm italic text-muted-foreground">No description.</p>
          )}
        </section>

        {/* ── CTA + reactions (§02 order: description → the ONE primary action →
            reactions, on one line). State C (it's yours) replaces the copy CTA
            in the same slot — including the mobile pinned bar. ── */}
        <section className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-3 max-sm:justify-center">
          {isOwn && ownPersonaRef ? (
            <OwnPersonaCta editHref={personaEditorUrl(ownPersonaRef)} />
          ) : (
            <UsePersonaButton
              publicId={persona.publicId}
              existingPersonaRef={existingCopy?.personaRef ?? null}
              signedIn={!!viewerId}
              returnTo={canonicalPath}
            />
          )}
          <ReactionBar
            targetKind="persona"
            targetId={persona.publicId}
            counts={reactions.counts}
            mine={reactions.mine}
            signedIn={!!viewerId}
            returnTo={canonicalPath}
          />
        </section>

        {/* ── Version history (wireframe §02 timeline) ── */}
        <section className="mt-10 border-t pt-6">
          <div className="mb-4 flex items-baseline gap-2.5">
            <h2 className="text-sm font-semibold">Version history</h2>
            <span className="text-xs text-muted-foreground">
              {versions.length} {versions.length === 1 ? "version" : "versions"} · each frozen
            </span>
          </div>
          <ol className="flex flex-col">
            {versions.map((v, i) => {
              const isCurrent = v.seq === persona.currentSeq;
              return (
                <li key={v.seq} className="flex gap-3.5">
                  <div aria-hidden className="flex w-4 flex-col items-center">
                    {/* The current dot carries §02's soft primary halo — the one
                        place the timeline says "you are looking at this one". */}
                    <span
                      className={
                        isCurrent
                          ? "mt-1 size-3 rounded-full bg-primary ring-[3px] ring-primary/20"
                          : "mt-1 size-3 rounded-full border-2 border-border bg-background"
                      }
                    />
                    {i < versions.length - 1 ? <span className="w-0.5 flex-1 bg-border" /> : null}
                  </div>
                  <div className="flex-1 pb-4">
                    <div className="flex flex-wrap items-center gap-2 text-[13px]">
                      <span className={isCurrent ? "font-semibold" : "font-medium text-muted-foreground"}>
                        v{v.seq}
                      </span>
                      {isCurrent ? (
                        <span className="rounded border border-primary/35 bg-primary/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-[0.04em] text-primary">
                          {isOldVersion ? "Current" : "Current · shown above"}
                        </span>
                      ) : null}
                      {v.seq === 1 ? (
                        <span className="rounded border border-border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
                          First publish
                        </span>
                      ) : null}
                      <span className="text-[10.5px] text-muted-foreground/70">
                        {DATE_FORMAT_FULL.format(new Date(v.publishedAt))}
                      </span>
                      {!isCurrent && v.seq !== viewing.seq ? (
                        // §02 draws this as a quiet chip button, not a link —
                        // it sits inside a dense row of metadata.
                        <Link
                          href={withParam(personaUrl(persona.publicId, current.name), "version", String(v.seq))}
                          className="flex min-h-6 items-center rounded-md border border-border bg-secondary/60 px-2 py-0.5 text-[10px] font-medium text-foreground/90 transition-colors hover:bg-secondary touch-zone"
                        >
                          View this version
                        </Link>
                      ) : null}
                      {v.seq === viewing.seq && isOldVersion ? (
                        <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                          viewing
                        </span>
                      ) : null}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
          <p className="pl-7 text-[10px] leading-relaxed text-muted-foreground/60">
            Viewing an old version is read-only · a copy someone took from an older version stays on
            it until they choose to update.
          </p>
        </section>

        {/* ── Published-chats shelf (slice 4a). Anonymous stories are excluded
            at the query — listing one here would out its publisher (§3.4). ── */}
        <section id="chats" className="mt-8 border-t pt-6">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold">
              <span className="sm:hidden">Chats using this</span>
              <span className="hidden sm:inline">Published chats using this persona</span>{" "}
              <span className="ml-0.5 font-mono text-xs font-normal tabular-nums text-muted-foreground">
                {personaChatTotal}
              </span>
            </h2>
            {personaChats.length > 0 ? (
              <SortSwitch
                ariaLabel="Sort chats"
                options={PUBLISHED_CHAT_SORTS}
                labels={PUBLISHED_CHAT_SORT_LABELS}
                current={chatSort}
                hrefFor={(s) => `${withParam(canonicalPath, "chats", s === "top" ? null : s)}#chats`}
              />
            ) : null}
          </div>
          {personaChats.length === 0 ? (
            // §05: a calm, intentional empty — one teaching line, no action,
            // because nothing here is the VIEWER's to do.
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center">
              <span
                aria-hidden
                className="flex size-13 items-center justify-center rounded-xl border-[1.5px] border-dashed border-border text-xl text-muted-foreground/50"
              >
                ◇
              </span>
              <div className="flex flex-col items-center gap-1">
                <p className="text-sm font-semibold text-muted-foreground">No published chats yet</p>
                <p className="max-w-xs text-xs leading-relaxed text-muted-foreground/70">
                  When someone publishes a chat that features this persona, it’ll show up here.
                </p>
              </div>
            </div>
          ) : (
            // §02: poster cards, three up on desktop; below sm the shelf becomes
            // the sideways scroller the mobile frame draws.
            <ul className="-mx-4 flex snap-x snap-mandatory gap-3.5 overflow-x-auto px-4 pb-1 sm:mx-0 sm:grid sm:grid-cols-3 sm:overflow-visible sm:px-0">
              {personaChats.map((c) => {
                const publisher = c.publisherUserId
                  ? chatPublishers.get(c.publisherUserId)
                  : undefined;
                const cardId = chatCards.get(c.characterPublicId);
                return (
                  <li key={c.publicId} className="w-[62%] shrink-0 snap-start sm:w-auto">
                    <Link
                      href={publishedChatUrl(c.publicId, c.title)}
                      className="flex h-full flex-col overflow-hidden rounded-xl border border-border bg-card/60 transition-colors hover:bg-secondary/40"
                    >
                      {cardId ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={publicAvatarApi(cardId, AVATAR_TILE_WIDTH)}
                          alt=""
                          width={240}
                          height={120}
                          className="h-[88px] w-full object-cover object-top sm:h-[120px]"
                        />
                      ) : (
                        // The character was archived or removed: the story is
                        // still live and readable, so the card keeps its slot
                        // with a neutral plate rather than a broken image.
                        <span
                          aria-hidden
                          className="flex h-[88px] w-full items-center justify-center bg-secondary/60 text-xl text-muted-foreground/40 sm:h-[120px]"
                        >
                          ◱
                        </span>
                      )}
                      <div className="flex min-w-0 flex-1 flex-col gap-1.5 px-3 py-2.5">
                        <p className="truncate text-xs font-semibold">{c.title}</p>
                        <p className="mt-auto truncate font-mono text-[10px] text-muted-foreground">
                          w/ {c.characterName}
                          {publisher && !publisher.banned && publisher.handle
                            ? ` · @${publisher.handle}`
                            : ""}
                        </p>
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </main>
    </PublicShell>
  );
}

function parseSeq(raw: string): number | null {
  return /^\d{1,6}$/.test(raw) && Number(raw) >= 1 ? Number(raw) : null;
}

/** Wireframe §05: the attributed stub. Author/account deletes keep the linked
 *  chip; a moderation removal scrubs it (§5). No content, no versions, no CTA. */
async function TombstonedPersona({
  persona,
  removedKind,
}: {
  persona: PublishedPersonaRow;
  removedKind: NonNullable<PublishedPersonaRow["removedKind"]>;
}) {
  let title: string;
  let detail: string;
  let showChip: boolean;
  switch (removedKind) {
    case "author":
      title = "This persona was deleted by its author";
      detail =
        "The persona is gone. This record stays so published chats that used it keep their attribution.";
      showChip = true;
      break;
    case "account":
      title = "This persona's creator deleted their account";
      detail =
        "The persona is gone with it. This record stays so published chats that used it keep working.";
      showChip = true;
      break;
    case "moderation":
      title = "Removed by moderation";
      detail = "This persona violated the content guidelines and was removed.";
      showChip = false;
      break;
    default:
      return assertNever(removedKind);
  }

  let attribution: Attribution | null = null;
  if (showChip) {
    const creators = await attributionUsers(persona.sourceUserId ? [persona.sourceUserId] : []);
    const creator = persona.sourceUserId ? creators.get(persona.sourceUserId) : undefined;
    attribution =
      !creator || creator.banned
        ? { kind: "deleted" }
        : !creator.handle
          ? { kind: "legacy", name: creator.name }
          : { kind: "user", name: creator.name, handle: creator.handle, avatarUrl: creator.avatarUrl };
  }

  // §05: "reaction counts frozen". Removal is a soft mark, so the reactions
  // people left are still there — they are the last thing that survived, and the
  // frame shows them under the chip. A moderation removal shows none: the whole
  // record is scrubbed, chip included.
  const frozen = showChip
    ? Object.entries((await readReactions({ kind: "persona", id: persona.publicId }, null)).counts)
    : [];

  return (
    <PublicShell>
      <main className="mx-auto w-full max-w-2xl px-4 pb-12 pt-6 sm:pt-10 lg:px-8">
        <Tombstone title={title} detail={detail}>
          {attribution ? (
            <div className="rounded-md border border-border bg-card px-3.5 py-2">
              <AttributionChip attribution={attribution} size="compact" />
            </div>
          ) : null}
          {frozen.length > 0 ? (
            <dl className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-[11px] tabular-nums text-muted-foreground/70">
              {frozen.map(([emoji, n]) => (
                <div key={emoji} className="flex items-center gap-1.5">
                  <dt aria-hidden>{emoji}</dt>
                  <dd>
                    {n}
                    <span className="sr-only"> {emoji} reactions</span>
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </Tombstone>
      </main>
    </PublicShell>
  );
}
