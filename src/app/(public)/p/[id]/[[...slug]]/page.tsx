import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { notFound, permanentRedirect } from "next/navigation";
import { getSession } from "@/lib/auth/current-user";
import {
  getPublishedPersona,
  getVersionContent,
  listVersionMeta,
  type PublishedPersonaRow,
} from "@/lib/community/published-personas";
import { attributionUsers } from "@/lib/community/profiles";
import { readReactions } from "@/lib/community/reactions";
import { existingCopyOf } from "@/lib/community/persona-copies";
import { listPublishedChatsForPersona } from "@/lib/community/published-chats";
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
import { UsePersonaButton } from "@/components/community/use-persona";

/**
 * The public persona page — `/p/[id]` (community §3.4/§7, persona wireframe
 * §02/§05), on the slice-1b public-page template: (public) route group (18+
 * lockout → onboarding gates + the root ConsentGate overlay inherited), ALL
 * content server-rendered, id-canonical metadata, TrackEntityView. Reads ONLY
 * `published_*` rows — never the private persona table.
 *
 * The `[[...slug]]` segment is §7.1's decorative slug: resolution is by id
 * alone; a missing/stale/garbled slug 308s to the canonical URL. `?v=N` shows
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
  return `/api/public-avatar/persona/${encodeURIComponent(publicId)}/${seq}`;
}

export default async function PersonaPage(props: PageProps) {
  const { id, slug } = await props.params;
  const persona = await resolvePersona(id);
  if (!persona) notFound();

  // ── Tombstone stub (wireframe §05) — renders at any slug, no redirect
  // ceremony for a page whose content is gone. ──
  if (persona.removedKind !== null) {
    return <TombstonedPersona persona={persona} removedKind={persona.removedKind} />;
  }

  const versionParam = firstValue((await props.searchParams).v);
  const requestedSeq = versionParam === undefined ? persona.currentSeq : parseSeq(versionParam);
  if (requestedSeq === null || requestedSeq > persona.currentSeq) notFound();

  const current = await getVersionContent(persona.publicId, persona.currentSeq);
  if (!current) notFound();

  // §7.1 canonical slug: pure function of the CURRENT name (renames move the
  // canonical; old links 308 here).
  const expectedSlug = slugify(current.name);
  const givenSlug = (slug ?? []).join("/");
  if (givenSlug !== expectedSlug) {
    const canonical = personaUrl(persona.publicId, current.name);
    permanentRedirect(
      requestedSeq !== persona.currentSeq ? `${canonical}?v=${requestedSeq}` : canonical,
    );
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
    getSession(),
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
  const firstPublished = versions.at(-1)?.publishedAt ?? persona.publishedAt;
  const lastPublished = versions[0]?.publishedAt ?? persona.publishedAt;

  // Slice 3b. Reactions are keyed to the PERSONA, not the version being viewed —
  // an old-version view is a lens on the same published thing, so the bar shows
  // the same counts everywhere (splitting them per version would fragment the
  // ranking currency across a timeline nobody browses).
  const viewerId = session?.user?.id ?? null;
  const [reactions, existingCopy, personaChats] = await Promise.all([
    readReactions({ kind: "persona", id: persona.publicId }, viewerId),
    viewerId && !isOwn ? existingCopyOf(viewerId, persona.publicId) : Promise.resolve(null),
    listPublishedChatsForPersona(persona.publicId),
  ]);
  const chatPublishers = await attributionUsers(
    personaChats.map((c) => c.publisherUserId).filter((id): id is string => id !== null),
  );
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
      <main className="mx-auto w-full max-w-3xl px-4 pb-12 pt-8 lg:px-8">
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
              className="h-20 w-20 shrink-0 rounded-full border border-border object-cover sm:h-24 sm:w-24"
            />
          ) : (
            <span
              aria-hidden
              className="flex h-20 w-20 shrink-0 items-center justify-center rounded-full border border-border bg-primary/15 text-2xl font-semibold text-primary sm:h-24 sm:w-24"
            >
              {(viewing.name || "?").slice(0, 2).toUpperCase()}
            </span>
          )}

          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 sm:justify-start">
                <h1 className="min-w-0 truncate text-2xl font-semibold -tracking-[0.02em]">
                  {viewing.name}
                </h1>
                <span className="rounded-md border border-border bg-secondary px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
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

            <div className="flex items-center justify-center gap-2 sm:justify-start">
              <span className="text-[11px] uppercase tracking-wide text-muted-foreground/70">by</span>
              <AttributionChip attribution={attribution} size="compact" />
            </div>

          </div>
        </section>

        {/* ── Description (the frozen version's) ── */}
        <section className="mt-6">
          {viewing.description ? (
            <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-foreground/90">
              {viewing.description}
            </p>
          ) : (
            <p className="text-sm italic text-muted-foreground">No description.</p>
          )}
        </section>

        {/* ── CTA + reactions (wireframe §02 order: description → primary action
            → reactions). State C (it's yours) replaces the copy CTA. ── */}
        <section className="mt-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          {isOwn ? (
            <Link
              href={`/personas/${encodeURIComponent(persona.sourcePersonaId)}`}
              className="rounded-lg border border-border bg-secondary/50 px-3.5 py-2 text-xs font-medium text-foreground transition-colors hover:bg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              This is yours — edit persona →
            </Link>
          ) : (
            <UsePersonaButton
              publicId={persona.publicId}
              existingPersonaId={existingCopy?.personaId ?? null}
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
            className="sm:items-end"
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
                    <span
                      className={
                        isCurrent
                          ? "mt-1 h-3 w-3 rounded-full bg-primary"
                          : "mt-1 h-3 w-3 rounded-full border-2 border-border bg-background"
                      }
                    />
                    {i < versions.length - 1 ? <span className="w-px flex-1 bg-border" /> : null}
                  </div>
                  <div className="flex-1 pb-5">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className={isCurrent ? "font-semibold" : "font-medium text-muted-foreground"}>
                        v{v.seq}
                      </span>
                      {isCurrent ? (
                        <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
                          Current
                        </span>
                      ) : null}
                      {v.seq === 1 ? (
                        <span className="rounded border border-border px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                          First publish
                        </span>
                      ) : null}
                      <span className="text-xs text-muted-foreground/70">
                        {DATE_FORMAT_FULL.format(new Date(v.publishedAt))}
                      </span>
                      {!isCurrent && v.seq !== viewing.seq ? (
                        <Link
                          href={`${personaUrl(persona.publicId, current.name)}?v=${v.seq}`}
                          className="text-xs font-medium underline underline-offset-4 hover:text-foreground"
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
          <p className="text-[11px] leading-relaxed text-muted-foreground/60">
            Viewing an old version is read-only — every published version stays frozen and public.
          </p>
        </section>

        {/* ── Published-chats shelf (slice 4a). Anonymous stories are excluded
            at the query — listing one here would out its publisher (§3.4). ── */}
        <section className="mt-8 border-t pt-6">
          <div className="mb-4 flex items-baseline gap-2.5">
            <h2 className="text-sm font-semibold">Published chats using this persona</h2>
            <span className="text-xs tabular-nums text-muted-foreground">{personaChats.length}</span>
          </div>
          {personaChats.length === 0 ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center">
              <span
                aria-hidden
                className="flex h-11 w-11 items-center justify-center rounded-xl border-[1.5px] border-dashed border-border text-lg text-muted-foreground/50"
              >
                ◇
              </span>
              <div className="flex flex-col items-center gap-1">
                <p className="text-sm font-semibold text-muted-foreground">No published chats yet</p>
                <p className="max-w-xs text-xs leading-relaxed text-muted-foreground/70">
                  When someone publishes a chat that features this persona, it&apos;ll show up here.
                </p>
              </div>
            </div>
          ) : (
            <ul className="flex flex-col gap-2.5">
              {personaChats.map((c) => {
                const publisher = c.publisherUserId
                  ? chatPublishers.get(c.publisherUserId)
                  : undefined;
                return (
                  <li key={c.publicId}>
                    <Link
                      href={publishedChatUrl(c.publicId, c.title)}
                      className="flex items-center gap-3 rounded-xl border border-border px-4 py-3 transition-colors hover:bg-secondary/40"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold">{c.title}</p>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">
                          with {c.characterName}
                          {publisher && !publisher.banned && publisher.handle
                            ? ` · @${publisher.handle}`
                            : ""}
                          {` · ${c.messageCount} ${c.messageCount === 1 ? "message" : "messages"}`}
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
      </main>
    </PublicShell>
  );
}

function firstValue(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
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
