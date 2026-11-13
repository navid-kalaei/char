import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { notFound } from "next/navigation";
import { redirectToCanonical } from "@/lib/community/canonical";
import { ANONYMOUS_SPEAKER } from "@/lib/prompts/speaker-names";
import { firstValue } from "@/lib/url-params";
import { and, eq, isNull } from "drizzle-orm";
import { db, publishedCharacter } from "@/db/index";
import { prefetchSession } from "@/lib/auth/current-user";
import {
  getPublishedChat,
  listPublishedChatMessages,
  listPublishedChatsForCharacter,
  type PublishedChatRow,
} from "@/lib/community/published-chats";
import { getPublishedPersona, getVersionContent } from "@/lib/community/published-personas";
import { listContinuations } from "@/lib/community/forks";
import { attributionUsers } from "@/lib/community/profiles";
import { readReactionsForTargets, EMPTY_REACTIONS } from "@/lib/community/reactions";
import { isFavorited } from "@/lib/community/favorites";
import { recordView, viewContext } from "@/lib/community/views";
import {
  ogImageUrl,
  publishedChatUrl,
  personaUrl,
  characterUrl,
  slugify,
  startChatUrl,
  characterUnlockUrl,
} from "@/lib/community/urls";
import { canUseCharacter } from "@/lib/community/character-unlocks";
import { formatPriceUsd } from "@/lib/community/character-pricing";
import { ogMetadata } from "@/lib/community/og";
import type { EntityViewProps } from "@/lib/community/analytics";
import { ShareSheet } from "@/components/community/share-sheet";
import { chatMessageTargetId, lovedTotal } from "@/lib/community/types";
import { parseCommentSort } from "@/lib/community/validators";
import { getActivePersona } from "@/lib/personas/personas";
import { assertNever, cn } from "@/lib/utils";
import { PublicShell } from "@/components/public-shell";
import { TrackEntityView } from "@/components/community/track-entity-view";
import { AttributionChip, type Attribution } from "@/components/community/attribution-chip";
import { Tombstone } from "@/components/community/tombstone";
import { ReactionBar } from "@/components/community/reaction-bar";
import { ReactionCount } from "@/components/community/reaction-count";
import { FavoriteStar } from "@/components/community/favorite-star";
import { ReportMenu } from "@/components/community/report-modal";
import { BranchFromHere, ForkCta } from "@/components/community/fork-chat";
import { StoryRows } from "@/components/community/story-rows";
import { Comments } from "@/components/community/comments";
import { MessageContent } from "@/components/message-content";
import { MESSAGE_BODY_TEXT, MESSAGE_META_TEXT, MESSAGE_SPEAKER_TEXT } from "@/components/message-type";
import { avatarSized, publicAvatarApi, publicPersonaAvatarApi } from "@/lib/api-urls";
import { AVATAR_PEEK_WIDTH } from "@/lib/images/avatar-sizes";
import { AI_DISCLOSURE_SHORT } from "@/components/ai-disclosure";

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

/** Rows the "more stories" rail shows after this story filters itself out. */
const MORE_STORIES_LIMIT = 5;

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export default async function PublishedChatPage(props: PageProps) {
  // Started here, awaited at the Promise.all below — it depends on none of the
  // resolves in between and used to wait behind all of them.
  const sessionPending = prefetchSession();
  const { id, slug } = await props.params;
  const chat = await resolveChat(id);
  if (!chat) notFound();
  // Unknown/garbage `?comments=` falls back to the default rather than 400ing a
  // crawler out of a perfectly good page.
  const searchParams = await props.searchParams;
  const commentSort = parseCommentSort(firstValue(searchParams.comments));

  // ── Tombstone stub (wireframe §04) — renders at any slug. ──
  if (chat.removedKind !== null) {
    return <TombstonedChat chat={chat} removedKind={chat.removedKind} />;
  }

  // §7.1 canonical slug: pure function of the CURRENT title (renames move the
  // canonical; old links 308 here).
  const expectedSlug = slugify(chat.title);
  const givenSlug = (slug ?? []).join("/");
  // §11.9: the canonical 308 carries the whole query (it used to drop `?c=`).
  if (givenSlug !== expectedSlug) {
    redirectToCanonical(publishedChatUrl(chat.publicId, chat.title), searchParams);
  }

  const [messages, session, personaParent, personaVersion, catalogRows, continuations, moreStories] = await Promise.all([
    listPublishedChatMessages(chat.publicId),
    sessionPending,
    // Persona pin is OPTIONAL (2026-09-18): a pinless story renders its frozen
    // `speakerName` as a plain chip and looks nothing up.
    chat.personaPublicId ? getPublishedPersona(chat.personaPublicId) : Promise.resolve(null),
    chat.personaPublicId && chat.personaVersionSeq !== null
      ? getVersionContent(chat.personaPublicId, chat.personaVersionSeq)
      : Promise.resolve(null),
    // The character chip's avatar rides the LIVE catalog entry (the frozen name
    // is on the row). An archived/removed entry just drops the image — the
    // frozen story keeps rendering.
    db
      .select({
        cardId: publishedCharacter.cardId,
        publicId: publishedCharacter.publicId,
        sourceUserId: publishedCharacter.sourceUserId,
        priceMicro: publishedCharacter.priceMicro,
        salePriceMicro: publishedCharacter.salePriceMicro,
        saleEndsAt: publishedCharacter.saleEndsAt,
      })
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
    // The "more stories" rail: the character shelf's own query, over-fetched by
    // one so the rail still shows 5 after this story filters itself out.
    listPublishedChatsForCharacter(chat.characterPublicId, "top", MORE_STORIES_LIMIT + 1),
  ]);

  const viewerId = session?.user?.id ?? null;
  const isOwn = !!chat.publisherUserId && viewerId === chat.publisherUserId;
  const canonicalPath = publishedChatUrl(chat.publicId, chat.title);
  // Whose voice a fork would speak in — the VIEWER's active persona, not the
  // author's (the confirm says so out loud). Null when logged out or persona-less.
  const viewerPersona = viewerId ? await getActivePersona(viewerId) : null;
  // Paid characters: may this reader start a chat with the story's character?
  // (The fork buttons ask the same question server-side and answer 402.)
  const startAccess = catalogRows[0] ? await canUseCharacter(viewerId, catalogRows[0]) : null;
  // Both the art and the link ride the LIVE catalog entry: an archived/removed
  // character drops to a plain, unlinked chip rather than a dead blue link.
  const characterAvatarUrl = catalogRows[0]
    ? publicAvatarApi(catalogRows[0].cardId)
    : null;
  const characterHref = catalogRows[0]
    ? characterUrl(chat.characterPublicId, chat.characterName)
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

  // Speaker chip (§3.4): the frozen `speakerName` is the ONE label (persona
  // name, account first name, or the anonymous "You"). A pinned persona adds
  // its version avatar — the row survives persona tombstoning — and a link
  // when attributed: a live link on an anonymous story would out the publisher
  // (wireframe §01). A moderation scrub flattens the chip to a neutral label
  // (§5 matrix).
  const personaScrubbed = personaParent?.removedKind === "moderation";
  const personaName = personaScrubbed ? ANONYMOUS_SPEAKER : chat.speakerName;
  const personaAvatarUrl =
    !personaScrubbed && personaVersion?.hasAvatar && chat.personaPublicId && chat.personaVersionSeq !== null
      ? publicPersonaAvatarApi(chat.personaPublicId, chat.personaVersionSeq)
      : null;
  const personaHref =
    !chat.anonymous && !personaScrubbed && chat.personaPublicId
      ? personaUrl(chat.personaPublicId)
      : null;

  // Slice 6a: the §4 view counter (the publisher's own views excluded) and this
  // viewer's private save state.
  const [saved] = await Promise.all([
    isFavorited(viewerId, { kind: "chat", id: chat.publicId }),
    recordView("chat", chat.publicId, chat.publisherUserId, await viewContext(viewerId)),
  ]);

  // One query for every message's reaction state (never N round trips).
  const targetIds = messages.map((m) => chatMessageTargetId(chat.publicId, m.seq));
  const reactionsByTarget = await readReactionsForTargets("chat_message", targetIds, viewerId);
  // The LOVED total — the story-only negatives (😡 🤬) are reactions, not
  // love, and the /s index row this header mirrors excludes them too.
  const reactionTotal = [...reactionsByTarget.values()].reduce(
    (sum, state) => sum + lovedTotal(state.counts),
    0,
  );

  // The "more stories" rail: this story filtered out, publishers resolved in
  // one batch (an anonymous row's publisher id arrives null — masked in the
  // query). Row art rides the LIVE catalog card like the character chip; the
  // frozen pinned card is the fallback when the character left the catalog.
  const railStories = moreStories
    .filter((c) => c.publicId !== chat.publicId)
    .slice(0, MORE_STORIES_LIMIT);
  const railPublishers = await attributionUsers(
    railStories.map((c) => c.publisherUserId).filter((id): id is string => id !== null),
  );
  const railRows = railStories.map((c) => {
    const publisher = c.publisherUserId ? railPublishers.get(c.publisherUserId) : undefined;
    return {
      publicId: c.publicId,
      title: c.title,
      by:
        publisher && !publisher.banned && publisher.handle
          ? `@${publisher.handle}`
          : "Anonymous",
      messageCount: c.messageCount,
      forkCount: c.forkCount,
      viewCount: c.viewCount,
      artCardId: catalogRows[0]?.cardId ?? chat.characterCardId,
    };
  });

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
          live room (§02). Amber on the near-black chrome plane: the story is
          frozen, and that is a permanence statement, not an error. */}
      <div className="sticky top-0 z-30 flex items-center gap-2 border-b bg-sidebar px-4 py-1.5 lg:px-5">
        <span className="font-mono text-[9.5px] font-medium uppercase tracking-[0.08em] text-warning/90">
          <span className="sm:hidden">◱ Read-only story</span>
          <span className="hidden sm:inline">◱ Read-only · published story</span>
        </span>
        {/* L5: the story is a conversation with an AI — say so where the
            reader always sees it (the ribbon is sticky). */}
        <span className="font-mono text-[9.5px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
          · {AI_DISCLOSURE_SHORT}
        </span>
        <span className="ml-auto hidden truncate font-mono text-[10px] text-muted-foreground/70 sm:block">
          char.chat{canonicalPath}
        </span>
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

      <main className="mx-auto w-full max-w-3xl px-4 pb-12 pt-6 lg:px-8">
        {/* ── Story header ── */}
        <section className="border-b pb-5">
          <div className="flex flex-wrap items-start gap-3">
            <h1 className="min-w-0 flex-1 text-[21px] font-bold -tracking-[0.01em] sm:text-2xl">
              {chat.title}
            </h1>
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
          </div>
          {chat.description ? (
            <p className="mt-2.5 max-w-[560px] text-[12.5px] leading-relaxed text-muted-foreground">
              {chat.description}
            </p>
          ) : null}

          <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
            {/* Character — the story's anchor. Linked to the public character
                page whenever its catalog entry is still live (which is exactly
                when the art resolves). */}
            <CharacterChip
              name={chat.characterName}
              avatarUrl={characterAvatarUrl}
              href={characterHref}
            />

            {/* Publisher — label + identity in ONE bordered container, the same
                unit the character page's "created by" chip uses (§01). */}
            <span className="inline-flex items-center gap-2.5 rounded-md border border-border py-1.5 pl-2 pr-3.5">
              <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground/70">
                published by
              </span>
              <AttributionChip attribution={attribution} size="compact" />
            </span>

            {/* Speaker chip — linked to the persona page only when attributed
                AND pinned; otherwise a plain snapshot (§3.4's B1 anonymity
                rule; a persona-less story has nothing to link). */}
            <span
              className={
                personaHref
                  ? "inline-flex items-center gap-1.5 rounded-full border border-border py-1 pl-1 pr-3"
                  : "inline-flex items-center gap-1.5 rounded-full border border-dashed border-border py-1 pl-1 pr-3"
              }
            >
              {personaAvatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={personaAvatarUrl}
                  alt=""
                  width={22}
                  height={22}
                  className={
                    personaHref
                      ? "size-[22px] shrink-0 rounded-full border border-border object-cover"
                      : "size-[22px] shrink-0 rounded-full border border-border object-cover grayscale-[0.5]"
                  }
                />
              ) : (
                <span
                  aria-hidden
                  className="flex size-[22px] shrink-0 items-center justify-center rounded-full border border-dashed border-border text-[9px] text-muted-foreground"
                >
                  {personaName.slice(0, 1).toUpperCase()}
                </span>
              )}
              <span className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground/70">
                as
              </span>
              {personaHref ? (
                <Link
                  href={personaHref}
                  className="text-[11.5px] font-semibold text-primary underline-offset-2 hover:underline"
                >
                  {personaName}
                </Link>
              ) : (
                <span className="text-[11.5px] font-semibold text-muted-foreground">
                  {personaName}
                </span>
              )}
            </span>
          </div>

          {/* §02's stat row — glyph + number, zero-dropped like everywhere else. */}
          <div className="mt-3.5 flex flex-wrap items-center gap-x-4.5 gap-y-1 text-[11.5px] text-muted-foreground">
            <span>{`◇ ${chat.messageCount} ${chat.messageCount === 1 ? "message" : "messages"}`}</span>
            {/* Real since slice 6a — dropped at zero, like every other stat. */}
            {chat.viewCount > 0 ? (
              <span>{`◔ ${chat.viewCount} ${chat.viewCount === 1 ? "view" : "views"}`}</span>
            ) : null}
            {reactionTotal > 0 ? (
              <ReactionCount count={reactionTotal} labelled />
            ) : null}
            {/* Forks counts BOTH public and private continuations (4b) — no fake
                "0 forks" before anyone has taken it anywhere. */}
            {chat.forkCount > 0 ? (
              <span>{`⑂ ${chat.forkCount} ${chat.forkCount === 1 ? "fork" : "forks"}`}</span>
            ) : null}
            <span>{`published ${DATE_FORMAT.format(new Date(chat.publishedAt))}`}</span>
          </div>
        </section>

        {/* ── Frozen transcript ──
            §02's hybrid treatment, deliberately the SAME shape the live room
            renders (`MessageRow`): the character speaks as open prose behind a
            thread line, you answer in a quiet pill. A published story has to
            read exactly like the chat it came from. */}
        <section aria-label="Transcript" className="flex flex-col gap-4.5 py-6 lg:gap-[18px]">
          {messages.map((m) => {
            const targetId = chatMessageTargetId(chat.publicId, m.seq);
            const reactions = reactionsByTarget.get(targetId) ?? EMPTY_REACTIONS;
            const isUser = m.role === "user";
            const footer = (
              <>
                <ReactionBar
                  targetKind="chat_message"
                  targetId={targetId}
                  counts={reactions.counts}
                  mine={reactions.mine}
                  signedIn={!!viewerId}
                  returnTo={canonicalPath}
                />
                {/* Branch from this exact point — the mid-chat half of the ONE
                    fork flow (§03). Available on your own story too: a fork is
                    a private continuation, not a republish. */}
                <BranchFromHere
                  publicId={chat.publicId}
                  seq={m.seq}
                  messageCount={chat.messageCount}
                  characterName={chat.characterName}
                  characterAvatarUrl={characterAvatarUrl}
                  branchPreview={m.content}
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
              </>
            );

            if (isUser) {
              return (
                <article
                  key={m.seq}
                  id={`msg-${m.seq}`}
                  // `group` so the quiet "Branch from here" reveals on hover of
                  // the whole message (§02), not just of itself.
                  className="group flex max-w-[72%] flex-col items-end gap-1 self-end lg:max-w-[78%]"
                >
                  <div className="rounded-2xl rounded-br-4 bg-chat-user-bg px-3.5 py-2 text-chat-user-fg">
                    <MessageContent
                      text={m.content}
                      className={MESSAGE_BODY_TEXT}
                    />
                  </div>
                  <div className="flex flex-row-reverse items-center gap-1">{footer}</div>
                </article>
              );
            }

            return (
              <article
                key={m.seq}
                id={`msg-${m.seq}`}
                className="group flex max-w-[92%] items-start gap-2.5 lg:max-w-[88%] lg:gap-3"
              >
                <span className="relative mt-0.5 flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-secondary text-[10px] font-semibold text-muted-foreground lg:size-[30px]">
                  {chat.characterName.slice(0, 2).toUpperCase()}
                  {characterAvatarUrl ? (
                    // Plain <img> (not Radix AvatarImage — SSR renders nothing):
                    // the crawlable HTML must carry the imagery.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={avatarSized(characterAvatarUrl, AVATAR_PEEK_WIDTH)}
                      alt=""
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  ) : null}
                </span>
                <div className="min-w-0 flex-1 border-l-2 border-border/60 pl-3 lg:pl-3.5">
                  <div className="flex items-baseline gap-2">
                    <span className={MESSAGE_SPEAKER_TEXT}>
                      {chat.characterName}
                    </span>
                    <span className={cn("text-muted-foreground/70", MESSAGE_META_TEXT)}>{`msg ${m.seq}`}</span>
                  </div>
                  <MessageContent
                    text={m.content}
                    className={MESSAGE_BODY_TEXT}
                  />
                  <div className="mt-1.5 flex flex-wrap items-center gap-1">{footer}</div>
                </div>
              </article>
            );
          })}
        </section>

        {/* ── The one primary action (§02): a full-width band on the chrome
            plane, not a card — it's the page's floor. On a phone it PINS
            (§02 mobile "Fork & continue pinned" — open question 17, closed):
            sticky, not fixed, so it rides the viewport bottom while the
            transcript scrolls and releases into flow once the reader passes
            it. It pins above AppNav's tab bar, which every AppShell (guests
            included) mounts below `lg`: the ONE `--tab-bar-clearance`.
            Pinned, it is ONE row of the two buttons — the pitch text is
            desktop-only: with it the bar was ~190px over a transcript (M-17),
            and the fork dialog says the same thing before anything happens. ── */}
        <section className="-mx-4 flex items-center gap-2 border-y bg-sidebar px-4 py-2.5 max-sm:sticky max-sm:bottom-(--tab-bar-clearance) max-sm:z-30 sm:gap-4 sm:py-4 lg:-mx-8 lg:px-6">
          <div className="min-w-0 flex-1 max-sm:hidden">
            <p className="text-[13.5px] font-semibold">Want to see where it goes?</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Continue this story privately, as yourself — you get a copy of the transcript and
              write the rest. The original stays exactly as it is.
            </p>
          </div>
          <ForkCta
            publicId={chat.publicId}
            messageCount={chat.messageCount}
            characterName={chat.characterName}
            characterAvatarUrl={characterAvatarUrl}
            personaName={viewerPersona?.name ?? null}
            signedIn={!!viewerId}
            returnTo={canonicalPath}
            className="shrink-0 max-sm:flex-1"
          />
          {/* The reader→chatter conversion: a FRESH chat with this character,
              beside the fork. Only while the character is live in the catalog
              (the same gate as the chip's link); /start/[id] self-gates
              login/age/onboarding, so a plain link is the whole feature. */}
          {catalogRows[0] ? (
            <Link
              // A paid character the reader has not unlocked: the CTA says what
              // it costs and opens the unlock dialog. Reading the story is free.
              href={
                startAccess && !startAccess.ok
                  ? characterUnlockUrl(chat.characterPublicId, chat.characterName)
                  : startChatUrl(chat.characterPublicId)
              }
              data-attr={startAccess && !startAccess.ok ? "story:unlock" : "story:start-chat"}
              className="shrink-0 rounded-lg border border-border px-3.5 py-2 text-center text-xs font-semibold transition-colors hover:bg-secondary max-sm:flex-1"
            >
              {startAccess && !startAccess.ok
                ? `Unlock ${chat.characterName} for ${formatPriceUsd(startAccess.price.priceMicro)}`
                : "Start your own chat"}
            </Link>
          ) : null}
        </section>

        {/* ── Continuations: the PUBLISHED forks (§02) ── */}
        {continuations.length > 0 ? (
          <section aria-label="Continuations" className="mt-8 border-t pt-5">
            <h2 className="flex items-center gap-2.5 text-sm font-semibold">
              Continuations
              {/* Built as ONE string: React's SSR text separator would split
                  "2 published forks" across `<!-- -->` boundaries (slice-1b trap). */}
              <span className="font-mono text-[11px] font-normal tabular-nums text-muted-foreground">
                {`${continuations.length} published ${continuations.length === 1 ? "fork" : "forks"}`}
              </span>
            </h2>
            <ul className="mt-3 flex flex-col gap-2">
              {continuations.map((c) => (
                <li key={c.publicId}>
                  <Link
                    href={c.url}
                    className="flex items-center gap-3 rounded-md border border-border bg-card px-3.5 py-2.5 transition-colors hover:bg-secondary/50"
                  >
                    <span className="relative flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-secondary text-[10px] font-semibold text-muted-foreground">
                      {(c.handle ?? (c.anonymous ? "?" : "—")).slice(0, 2).toUpperCase()}
                      {c.avatarUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={c.avatarUrl}
                          alt=""
                          className="absolute inset-0 h-full w-full object-cover"
                        />
                      ) : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] font-semibold">{c.title}</span>
                      {/* ONE interpolated string, not adjacent text + expression
                          nodes: React's SSR separator would split "branched at
                          msg 5" in the served HTML (slice-1b trap). Anonymous
                          forks stay in the chain, without a handle — §1.3: a
                          chain never loses a link. */}
                      <span className="block truncate font-mono text-[10.5px] text-muted-foreground">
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

        {/* ── More stories with this character: the §01 shelf as a rail, so a
            finished reader has somewhere to go besides the back button. ── */}
        {railRows.length > 0 ? (
          <section aria-label="More stories" className="mt-8 border-t pt-5">
            <h2 className="text-sm font-semibold">{`More stories with ${chat.characterName}`}</h2>
            <div className="mt-3">
              <StoryRows rows={railRows} />
            </div>
          </section>
        ) : null}

        {/* ── Comments: first mount of the shared component (slice 5 re-mounts it
            on the character page + the image page) ── */}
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

/** §02's character chip: 3/4 art + the "CHARACTER" label + the name in link
 *  blue, linking to the public character page while its catalog entry is live. */
function CharacterChip({
  name,
  avatarUrl,
  href,
}: {
  name: string;
  avatarUrl: string | null;
  href: string | null;
}) {
  const body = (
    <>
      <span className="relative flex h-[42px] w-8 shrink-0 items-center justify-center overflow-hidden rounded-7 border border-border bg-secondary text-[11px] font-semibold text-muted-foreground">
        {name.slice(0, 2).toUpperCase()}
        {avatarUrl ? (
          // Plain <img> (not Radix AvatarImage — SSR renders nothing): the
          // crawlable HTML must carry the hero imagery.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={avatarSized(avatarUrl, AVATAR_PEEK_WIDTH)}
            alt=""
            className="absolute inset-0 h-full w-full object-cover object-top"
          />
        ) : null}
      </span>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground/70">
          character
        </span>
        <span className={href ? "truncate text-[12.5px] font-semibold text-primary" : "truncate text-[12.5px] font-semibold"}>
          {name}
        </span>
      </span>
    </>
  );
  const shell = "inline-flex items-center gap-2.5 rounded-md border border-border bg-card py-1.5 pl-1.5 pr-3";
  return href ? (
    <Link href={href} className={`${shell} transition-colors hover:bg-secondary/60`}>
      {body}
    </Link>
  ) : (
    <span className={shell}>{body}</span>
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
      <main className="mx-auto w-full max-w-2xl px-4 pb-12 pt-6 sm:pt-10 lg:px-8">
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
