import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { notFound, permanentRedirect } from "next/navigation";
import { and, eq, isNull } from "drizzle-orm";
import { db, publishedCharacter } from "@/db/index";
import { getSession } from "@/lib/auth/current-user";
import {
  getPublishedChat,
  listPublishedChatMessages,
  type PublishedChatRow,
} from "@/lib/community/published-chats";
import { getPublishedPersona, getVersionContent } from "@/lib/community/published-personas";
import { listContinuations } from "@/lib/community/forks";
import { attributionUsers } from "@/lib/community/profiles";
import { readReactionsForTargets, EMPTY_REACTIONS } from "@/lib/community/reactions";
import { isFavorited } from "@/lib/community/favorites";
import { recordView, viewContext } from "@/lib/community/views";
import { ogImageUrl, publishedChatUrl, personaUrl, slugify } from "@/lib/community/urls";
import { ogMetadata } from "@/lib/community/og";
import type { EntityViewProps } from "@/lib/community/analytics";
import { ShareSheet } from "@/components/community/share-sheet";
import { chatMessageTargetId } from "@/lib/community/types";
import { parseCommentSort } from "@/lib/community/validators";
import { getActivePersona } from "@/lib/personas/personas";
import { assertNever } from "@/lib/utils";
import { PublicShell } from "@/components/public-shell";
import { TrackEntityView } from "@/components/community/track-entity-view";
import { AttributionChip, type Attribution } from "@/components/community/attribution-chip";
import { Tombstone } from "@/components/community/tombstone";
import { ReactionBar } from "@/components/community/reaction-bar";
import { FavoriteStar } from "@/components/community/favorite-star";
import { ReportMenu } from "@/components/community/report-modal";
import { BranchFromHere, ForkCta } from "@/components/community/fork-chat";
import { Comments } from "@/components/community/comments";

/**
 * The read-only published-chat ("story") page — `/s/[id]` (community §3.2/§7,
 * chat-publishing wireframe §02), on the slice-1b public-page template:
 * (public) route group (gates + root ConsentGate inherited), ALL content
 * server-rendered, id-canonical metadata, TrackEntityView. Reads ONLY
 * `published_*` rows — never the private chat.
 *
 * Deliberately NOT the live room (the wireframe's one rule): a dark read-only
 * ribbon, a reading column, no composer, no rail shell. Slice 4b added the fork
 * affordances (the primary CTA + a per-message "Branch from here"), the
 * Continuations shelf of published forks, and the shared Comments mount.
 */

export const dynamic = "force-dynamic";

type PageProps = {
  params: Promise<{ id: string; slug?: string[] }>;
  /** `?c=top|new` — the comment sort. Server state, so the tab is a plain link. */
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const resolveChat = cache(async (rawParam: string): Promise<PublishedChatRow | null> => {
  let raw: string;
  try {
    raw = decodeURIComponent(rawParam);
  } catch {
    return null; // crawler garbage must 404, not URIError into a 500
  }
  return getPublishedChat(raw); // syntax-validates in-process first
});

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const { id } = await props.params;
  const chat = await resolveChat(id);
  // notFound() HERE, not only in the page body — the public-page template's
  // streaming rule: the status line must be decided before the first flush.
  if (!chat) notFound();
  if (chat.removedKind !== null) {
    return {
      title: "Removed story · Char",
      robots: { index: false },
      alternates: { canonical: publishedChatUrl(chat.publicId) },
    };
  }
  const blurb =
    chat.description.length > 160 ? `${chat.description.slice(0, 157)}…` : chat.description;
  return {
    title: `${chat.title} — Story · Char`,
    description: blurb || `A published chat with ${chat.characterName} on Char.`,
    alternates: { canonical: publishedChatUrl(chat.publicId, chat.title) },
    ...ogMetadata("s", chat.publicId),
  };
}

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export default async function PublishedChatPage(props: PageProps) {
  const { id, slug } = await props.params;
  const chat = await resolveChat(id);
  if (!chat) notFound();
  // Unknown/garbage `?c=` falls back to the default rather than 400ing a crawler
  // out of a perfectly good page.
  const rawSort = (await props.searchParams).c;
  const commentSort = parseCommentSort(typeof rawSort === "string" ? rawSort : undefined);

  // ── Tombstone stub (wireframe §04) — renders at any slug. ──
  if (chat.removedKind !== null) {
    return <TombstonedChat chat={chat} removedKind={chat.removedKind} />;
  }

  // §7.1 canonical slug: pure function of the CURRENT title (renames move the
  // canonical; old links 308 here).
  const expectedSlug = slugify(chat.title);
  const givenSlug = (slug ?? []).join("/");
  if (givenSlug !== expectedSlug) {
    permanentRedirect(publishedChatUrl(chat.publicId, chat.title));
  }

  const [messages, session, personaParent, personaVersion, catalogRows, continuations] = await Promise.all([
    listPublishedChatMessages(chat.publicId),
    getSession(),
    getPublishedPersona(chat.personaPublicId),
    getVersionContent(chat.personaPublicId, chat.personaVersionSeq),
    // The character chip's avatar rides the LIVE catalog entry (the frozen name
    // is on the row). An archived/removed entry just drops the image — the
    // frozen story keeps rendering.
    db
      .select({ cardId: publishedCharacter.cardId })
      .from(publishedCharacter)
      .where(
        and(
          eq(publishedCharacter.publicId, chat.characterPublicId),
          isNull(publishedCharacter.archivedAt),
        ),
      )
      .limit(1),
    // The Continuations shelf: PUBLISHED forks only. Private forks are counted
    // (`chat.forkCount`) but never listed — they are someone's private chat.
    listContinuations(chat.publicId),
  ]);

  const viewerId = session?.user?.id ?? null;
  const isOwn = !!chat.publisherUserId && viewerId === chat.publisherUserId;
  const canonicalPath = publishedChatUrl(chat.publicId, chat.title);
  // Whose voice a fork would speak in — the VIEWER's active persona, not the
  // author's (the confirm says so out loud). Null when logged out or persona-less.
  const viewerPersona = viewerId ? await getActivePersona(viewerId) : null;
  const characterAvatarUrl = catalogRows[0]
    ? `/api/public-avatar/${encodeURIComponent(catalogRows[0].cardId)}`
    : null;

  // Publisher attribution: the anonymous flag wins BEFORE any user lookup —
  // an anonymous row's publisher must never be joined for display (decision 1).
  let attribution: Attribution;
  if (chat.anonymous) {
    attribution = { kind: "anonymous" };
  } else {
    const creators = await attributionUsers(chat.publisherUserId ? [chat.publisherUserId] : []);
    const creator = chat.publisherUserId ? creators.get(chat.publisherUserId) : undefined;
    attribution =
      !creator || creator.banned
        ? { kind: "deleted" }
        : !creator.handle
          ? { kind: "legacy", name: creator.name }
          : { kind: "user", name: creator.name, handle: creator.handle, avatarUrl: creator.avatarUrl };
  }

  // Persona chip (§3.4): the pinned version row survives persona tombstoning,
  // so the snapshot always renders — EXCEPT a moderation scrub, which flattens
  // the chip to a neutral "User" (§5 matrix). Linked only when attributed: a
  // live link on an anonymous story would out the publisher (wireframe §01).
  const personaScrubbed = personaParent?.removedKind === "moderation";
  const personaName = personaScrubbed ? "User" : (personaVersion?.name ?? "User");
  const personaAvatarUrl =
    !personaScrubbed && personaVersion?.hasAvatar
      ? `/api/public-avatar/persona/${encodeURIComponent(chat.personaPublicId)}/${chat.personaVersionSeq}`
      : null;
  const personaLinked = !chat.anonymous && !personaScrubbed;

  // Slice 6a: the §4 view counter (the publisher's own views excluded) and this
  // viewer's private save state.
  const [saved] = await Promise.all([
    isFavorited(viewerId, { kind: "chat", id: chat.publicId }),
    recordView("chat", chat.publicId, chat.publisherUserId, await viewContext(viewerId)),
  ]);

  // One query for every message's reaction state (never N round trips).
  const targetIds = messages.map((m) => chatMessageTargetId(chat.publicId, m.seq));
  const reactionsByTarget = await readReactionsForTargets("chat_message", targetIds, viewerId);
  const reactionTotal = [...reactionsByTarget.values()].reduce(
    (sum, state) => sum + Object.values(state.counts).reduce((a, b) => a + b, 0),
    0,
  );

  // The §9 entity contract, hoisted so TrackEntityView and ShareSheet aggregate
  // on ONE key rather than two hand-built objects (rule 11).
  const entity: EntityViewProps = {
    entity_kind: "chat",
    entity_id: chat.publicId,
    entity_name: chat.title,
    creator_handle: attribution.kind === "user" ? attribution.handle : null,
  };

  return (
    <PublicShell>
      <TrackEntityView entity={entity} />

      {/* The read-only ribbon — the thing that makes this unmistakably not the
          live room (wireframe §02). */}
      <div className="sticky top-0 z-30 flex items-center gap-2 bg-foreground px-4 py-1.5 text-background">
        <span className="text-[10px] font-semibold uppercase tracking-[0.08em]">
          ◱ Read-only · published story
        </span>
        <span className="ml-auto hidden truncate font-mono text-[11px] opacity-60 sm:block">
          char.chat{canonicalPath}
        </span>
      </div>

      <main className="mx-auto w-full max-w-3xl px-4 pb-12 pt-8 lg:px-8">
        {/* ── Story header ── */}
        <section className="border-b pb-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <h1 className="min-w-0 text-2xl font-semibold -tracking-[0.02em]">{chat.title}</h1>
            {/* The private ☆ — trailing the title, far from the per-message ♥
                bars in the transcript (retention wireframe §2a). */}
            <FavoriteStar
              targetKind="chat"
              targetId={chat.publicId}
              favorited={saved}
              signedIn={!!viewerId}
              returnTo={canonicalPath}
            />
            <ShareSheet
              path={canonicalPath}
              ogPath={ogImageUrl("s", chat.publicId)}
              title={chat.title}
              label="story"
              entity={entity}
            />
            {!isOwn ? (
              <ReportMenu
                targetKind="chat"
                targetId={chat.publicId}
                targetLabel="story"
                signedIn={!!viewerId}
                returnTo={canonicalPath}
              />
            ) : null}
          </div>
          {chat.description ? (
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
              {chat.description}
            </p>
          ) : null}

          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2.5">
            {/* Character — unlinked until the public character page ships (slice 5). */}
            <span className="inline-flex items-center gap-2 rounded-lg border border-border bg-secondary/40 px-2.5 py-1.5">
              {characterAvatarUrl ? (
                // Plain <img> (not Radix AvatarImage — SSR renders nothing): the
                // crawlable HTML must carry the hero imagery.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={characterAvatarUrl}
                  alt=""
                  width={28}
                  height={28}
                  className="h-7 w-7 shrink-0 rounded-md border border-border object-cover"
                />
              ) : (
                <span
                  aria-hidden
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-primary/15 text-[11px] font-semibold text-primary"
                >
                  {chat.characterName.slice(0, 2).toUpperCase()}
                </span>
              )}
              <span className="flex flex-col leading-tight">
                <span className="text-[9px] uppercase tracking-wide text-muted-foreground/70">
                  character
                </span>
                <span className="text-xs font-semibold">{chat.characterName}</span>
              </span>
            </span>

            {/* Publisher */}
            <span className="inline-flex items-center gap-2">
              <span className="text-[11px] uppercase tracking-wide text-muted-foreground/70">by</span>
              <AttributionChip attribution={attribution} size="compact" />
            </span>

            {/* Persona chip — linked when attributed, unlinked snapshot when
                anonymous (§3.4's B1 anonymity rule). */}
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1">
              {personaAvatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={personaAvatarUrl}
                  alt=""
                  width={20}
                  height={20}
                  className="h-5 w-5 shrink-0 rounded-full border border-border object-cover"
                />
              ) : (
                <span
                  aria-hidden
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-dashed border-border text-[9px] text-muted-foreground"
                >
                  {personaName.slice(0, 1).toUpperCase()}
                </span>
              )}
              <span className="text-[9px] uppercase tracking-wide text-muted-foreground/70">as</span>
              {personaLinked ? (
                <Link
                  href={personaUrl(chat.personaPublicId)}
                  className="text-xs font-semibold underline-offset-2 hover:underline"
                >
                  {personaName}
                </Link>
              ) : (
                <span className="text-xs font-semibold text-muted-foreground">{personaName}</span>
              )}
            </span>
          </div>

          <p className="mt-3 text-xs text-muted-foreground/80">
            {chat.messageCount} {chat.messageCount === 1 ? "message" : "messages"}
            {/* Real since slice 6a — dropped at zero, like every other stat. */}
            {chat.viewCount > 0 ? ` · ${chat.viewCount} ${chat.viewCount === 1 ? "view" : "views"}` : ""}
            {reactionTotal > 0 ? ` · ${reactionTotal} ${reactionTotal === 1 ? "reaction" : "reactions"}` : ""}
            {/* Forks counts BOTH public and private continuations (4b) — no fake
                "0 forks" before anyone has taken it anywhere. */}
            {chat.forkCount > 0 ? ` · ${chat.forkCount} ${chat.forkCount === 1 ? "fork" : "forks"}` : ""}
            {" · published "}
            {DATE_FORMAT.format(new Date(chat.publishedAt))}
          </p>
        </section>

        {/* ── Frozen transcript ── */}
        <section aria-label="Transcript" className="flex flex-col gap-6 pt-6">
          {messages.map((m) => {
            const targetId = chatMessageTargetId(chat.publicId, m.seq);
            const reactions = reactionsByTarget.get(targetId) ?? EMPTY_REACTIONS;
            const isUser = m.role === "user";
            return (
              <article
                key={m.seq}
                id={`msg-${m.seq}`}
                // `group` so a message's quiet "Branch from here" can reveal on
                // hover of the whole bubble (wireframe §02), not just of itself.
                className={
                  isUser ? "group flex flex-col items-end" : "group flex flex-col items-start"
                }
              >
                <div
                  className={
                    isUser
                      ? "max-w-[85%] rounded-2xl rounded-tr-sm border border-border bg-secondary px-4 py-3 sm:max-w-[75%]"
                      : "max-w-[85%] rounded-2xl rounded-tl-sm border border-border bg-card px-4 py-3 sm:max-w-[75%]"
                  }
                >
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground/70">
                    {isUser ? personaName : chat.characterName}
                  </p>
                  <div className="whitespace-pre-wrap text-[15px] leading-relaxed text-foreground/90">
                    {m.content}
                  </div>
                </div>
                <div
                  className={
                    isUser
                      ? "mt-1.5 flex flex-row-reverse items-center gap-1"
                      : "mt-1.5 flex items-center gap-1"
                  }
                >
                  <ReactionBar
                    targetKind="chat_message"
                    targetId={targetId}
                    counts={reactions.counts}
                    mine={reactions.mine}
                    signedIn={!!viewerId}
                    returnTo={canonicalPath}
                  />
                  {/* Branch from this exact point — the mid-chat half of the ONE
                      fork flow (wireframe §03). Available on your own story too:
                      a fork is a private continuation, not a republish. */}
                  <BranchFromHere
                    publicId={chat.publicId}
                    seq={m.seq}
                    messageCount={chat.messageCount}
                    characterName={chat.characterName}
                    personaName={viewerPersona?.name ?? null}
                    signedIn={!!viewerId}
                    returnTo={canonicalPath}
                  />
                  {!isOwn ? (
                    <ReportMenu
                      targetKind="chat_message"
                      targetId={targetId}
                      targetLabel="message"
                      signedIn={!!viewerId}
                      returnTo={canonicalPath}
                    />
                  ) : null}
                </div>
              </article>
            );
          })}
        </section>

        {/* ── The one primary action (wireframe §02) ── */}
        <section className="mt-8 flex flex-col items-center gap-2 rounded-2xl border border-border bg-secondary/30 px-4 py-6 text-center">
          <p className="text-sm font-semibold">Want to see where it goes?</p>
          <p className="max-w-md text-xs text-muted-foreground">
            Continue this story privately, as yourself — you get a copy of the transcript and write
            the rest. The original stays exactly as it is.
          </p>
          <ForkCta
            publicId={chat.publicId}
            messageCount={chat.messageCount}
            characterName={chat.characterName}
            personaName={viewerPersona?.name ?? null}
            signedIn={!!viewerId}
            returnTo={canonicalPath}
            className="mt-1.5"
          />
        </section>

        {/* ── Continuations: the PUBLISHED forks (wireframe §02) ── */}
        {continuations.length > 0 ? (
          <section aria-label="Continuations" className="mt-10 border-t pt-6">
            <h2 className="text-sm font-semibold">
              Continuations{" "}
              {/* Built as ONE string: React's SSR text separator would split
                  "2 published forks" across `<!-- -->` boundaries (slice-1b trap). */}
              <span className="ml-0.5 font-normal tabular-nums text-muted-foreground">
                {`${continuations.length} published ${continuations.length === 1 ? "fork" : "forks"}`}
              </span>
            </h2>
            <ul className="mt-3 flex flex-col gap-2">
              {continuations.map((c) => (
                <li key={c.publicId}>
                  <Link
                    href={c.url}
                    className="flex items-center gap-3 rounded-xl border border-border px-3.5 py-2.5 transition-colors hover:bg-secondary/50"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{c.title}</span>
                      {/* ONE interpolated string, not adjacent text + expression
                          nodes: React's SSR separator would split "branched at
                          msg 5" in the served HTML (slice-1b trap). Anonymous
                          forks stay in the chain, without a handle — §1.3: a
                          chain never loses a link. */}
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {`${
                          c.handle ? `@${c.handle}` : c.anonymous ? "Anonymous" : "deleted user"
                        } · branched at msg ${c.branchSeq}${
                          c.addedMessages > 0 ? ` · +${c.addedMessages} msgs` : ""
                        }`}
                      </span>
                    </span>
                    <span aria-hidden className="text-muted-foreground/60">
                      ›
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {/* ── Comments: first mount of the shared component (slice 5 re-mounts it
            on the character page + lightbox) ── */}
        <Comments
          targetKind="chat"
          targetId={chat.publicId}
          sort={commentSort}
          viewerId={viewerId}
          basePath={canonicalPath}
        />

        <p className="mt-10 border-t pt-4 text-center text-xs text-muted-foreground/60">
          This is a frozen copy, published {DATE_FORMAT.format(new Date(chat.publishedAt))} — the
          story ends here.
        </p>
      </main>
    </PublicShell>
  );
}

/** Wireframe §04: the attributed stub. Author/account deletes keep the chip
 *  (anonymous stories keep their anonymity instead); moderation scrubs it. */
async function TombstonedChat({
  chat,
  removedKind,
}: {
  chat: PublishedChatRow;
  removedKind: NonNullable<PublishedChatRow["removedKind"]>;
}) {
  let title: string;
  let detail: string;
  let showChip: boolean;
  switch (removedKind) {
    case "author":
      title = "This story was deleted by its author";
      detail =
        "The transcript is gone. This record stays so links and forks keep their trail.";
      showChip = true;
      break;
    case "account":
      title = "This story's publisher deleted their account";
      detail = "The transcript is gone with it. This record stays so links keep working.";
      showChip = true;
      break;
    case "moderation":
      title = "Removed by moderation";
      detail = "This story violated the content guidelines and was removed.";
      showChip = false;
      break;
    default:
      return assertNever(removedKind);
  }

  let attribution: Attribution | null = null;
  if (showChip) {
    if (chat.anonymous) {
      attribution = { kind: "anonymous" };
    } else {
      const creators = await attributionUsers(chat.publisherUserId ? [chat.publisherUserId] : []);
      const creator = chat.publisherUserId ? creators.get(chat.publisherUserId) : undefined;
      attribution =
        !creator || creator.banned
          ? { kind: "deleted" }
          : !creator.handle
            ? { kind: "legacy", name: creator.name }
            : { kind: "user", name: creator.name, handle: creator.handle, avatarUrl: creator.avatarUrl };
    }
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
