import { Lock } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { prefetchSession } from "@/lib/auth/current-user";
import { checkHandle, parseProfileImageSort } from "@/lib/community/validators";
import { getPublicProfile, profileCounts, type PublicProfile } from "@/lib/community/profiles";
import { listPublishedForUser } from "@/lib/community/published-personas";
import { listPublishedChatsForUser } from "@/lib/community/published-chats";
import { listPublishedCharactersForUser } from "@/lib/characters/published-cards";
import { listPublishedImagesForUser } from "@/lib/community/published-images";
import { familyStats } from "@/lib/community/remix";
import { countReactionsForTargets, readReactionsForTargets } from "@/lib/community/reactions";
import { ogImageUrl, profileUrl } from "@/lib/community/urls";
import { lovedTotal } from "@/lib/community/types";
import { ogMetadata } from "@/lib/community/og";
import type { EntityViewProps } from "@/lib/community/analytics";
import { ShareSheet } from "@/components/community/share-sheet";
import { imagePath } from "@/lib/images/urls";
import { PublicShell } from "@/components/public-shell";
import { TrackEntityView } from "@/components/community/track-entity-view";
import { ReportMenu } from "@/components/community/report-modal";
import { ProfileTabs } from "./profile-tabs";
import { parseProfileTab } from "./tabs";
import { firstValue } from "@/lib/url-params";
import { ProfileAvatar } from "./profile-avatar";
import { EditNameButton } from "./edit-name";
import { EditBioButton } from "./edit-bio";

/**
 * The public profile — `/u/[handle]` (community §2, wireframe "Profile and
 * Handle" §02–03) and THE public-page template later community pages copy:
 * lives in the (public) route group (18+ lockout → onboarding gates + the
 * crawlable ConsentGate overlay inherited from the group/root layouts, never
 * re-implemented), server-renders ALL content (no cloaking — §8.1), carries
 * canonical metadata, and mounts TrackEntityView (§9).
 *
 * Renders ONLY public identity fields + published content (none exists yet —
 * the tabs are intentional empty states until slices 3–5). Bio deliberately
 * absent until slice 3 ships it WITH the report plumbing.
 */

export const dynamic = "force-dynamic";

type PageProps = {
  params: Promise<{ handle: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

/** `generateMetadata` takes the same props but reads only `params`. */
type MetadataProps = { params: Promise<{ handle: string }> };

async function resolveProfile(rawParam: string): Promise<PublicProfile | null> {
  let raw: string;
  try {
    raw = decodeURIComponent(rawParam);
  } catch {
    // Crawler garbage like /u/%e0%a4%a must 404, not URIError into a 500.
    return null;
  }
  // Syntax + reserved words are decided in-process — a malformed handle costs
  // no query. Mixed case normalizes (the URL is case-insensitive; the canonical
  // below points at the lowercase form).
  const check = checkHandle(raw);
  if (!check.ok) return null;
  return getPublicProfile(check.handle);
}

export async function generateMetadata(props: MetadataProps): Promise<Metadata> {
  const { handle } = await props.params;
  // Shares the page's query via React cache() on getPublicProfile.
  const profile = await resolveProfile(handle);
  // notFound() HERE, not only in the page body: (public)/loading.tsx makes this
  // route stream, and a notFound() thrown after the shell flushed arrives too
  // late to change the status line — the visitor gets the 404 UI over HTTP 200,
  // which crawlers index as thin content. generateMetadata resolves BEFORE the
  // first flush, so this is what makes an unknown handle a real HTTP 404.
  if (!profile) notFound();
  const title = `${profile.name} (@${profile.handle}) · Char`;
  return {
    title,
    description: `${profile.name} (@${profile.handle}) on Char — their published characters, chats, images and personas.`,
    // Id-canonical (§7.1/§8.1): mixed-case URLs resolve but canonicalize here.
    // Indexed on purpose — no robots key (§8.1: index every legal public page).
    alternates: { canonical: profileUrl(profile.handle) },
    ...ogMetadata("u", profile.handle),
  };
}

const JOINED_FORMAT = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" });

/**
 * One headline stat — number over label, per §02's counts row. `tone` paints the
 * two aggregate stats their semantic colour (blue = the reactions total the
 * design highlights; violet = everything remix); the content counts stay neutral.
 */
function Stat({
  value,
  label,
  tone = "neutral",
}: {
  value: number;
  label: React.ReactNode;
  tone?: "neutral" | "primary" | "remix";
}) {
  return (
    <div className="flex flex-col items-center gap-0.5 sm:items-start">
      <span
        className={
          tone === "primary"
            ? "text-[17px] font-bold leading-none tabular-nums text-primary"
            : tone === "remix"
              ? "text-[17px] font-bold leading-none tabular-nums text-remix"
              : "text-[17px] font-bold leading-none tabular-nums"
        }
      >
        {value}
      </span>
      <span className="text-[10.5px] text-muted-foreground">{label}</span>
    </div>
  );
}

export default async function ProfilePage(props: PageProps) {
  // Started here, awaited below — it depends on neither the params nor the
  // profile lookup, and used to run strictly after both.
  const sessionPending = prefetchSession();
  const { handle } = await props.params;
  const profile = await resolveProfile(handle);
  if (!profile) notFound();
  // §11.12: which tab is open is URL state, so a profile's most-linkable views
  // are linkable. Junk falls back to the first tab — never a 404 on a public
  // browse surface (§11.11).
  const sp = await props.searchParams;
  const activeTab = parseProfileTab(firstValue(sp.tab));
  // §11.12 again, for the Top | New switch: the ranked view of a profile is as
  // linkable as the tab it sits in. Parsed with the SAME function the image
  // `origin` param uses, so the page and the link it emits can't disagree.
  const activeSort = parseProfileImageSort(firstValue(sp.sort));

  const session = await sessionPending;
  const isOwn = session?.user?.id === profile.id;
  // Slices 3a/4a replaced the personas/chats zeros with the real published
  // lists (the seam each content slice fills — see profileCounts). The chats
  // query EXCLUDES anonymous publications (decision 1).
  const [publishedPersonas, publishedChats, publishedCharacters, publishedImages] = await Promise.all([
    listPublishedForUser(profile.id),
    listPublishedChatsForUser(profile.id),
    // Slice 5b fills the characters zero (the tab and its count go live
    // together — a real count over an empty tab reads as broken).
    listPublishedCharactersForUser(profile.id),
    // Slice 5c. Deliberately includes images a character's creator has HIDDEN
    // from their page (decision 19): a hide is that creator's page curation, and
    // it must never reach into the publisher's own profile.
    listPublishedImagesForUser(profile.id),
  ]);
  // Slice 3b fills the reactions zero: totals across the content types that
  // have a reaction bar AND a cheap per-user key (personas). Bounded by the ids
  // already loaded above — an index probe per id, not a scan.
  // ponytail: chat_message reactions aren't counted here — their target ids are
  // per-message composites (publicId:seq), so a per-user total needs either a
  // prefix scan (collation-fragile) or a denormalized counter; add with the
  // slice-6 counting infrastructure if the stat matters.
  const [reactionsReceived, family, imageReactionStates] = await Promise.all([
    countReactionsForTargets("persona", publishedPersonas.map((p) => p.publicId)),
    // H5: ONE recursive walk seeded with every character they published, so the
    // headline includes what their work grew into downstream — "look what I
    // started" instead of "I got robbed". Character reactions join the
    // reactions stat with slice 6's counting infrastructure.
    familyStats(publishedCharacters.map((c) => c.publicId)),
    // §03's image tiles carry the public reaction count. One grouped query over the ids
    // already in hand — the same read the gallery does, not a per-tile fan-out.
    readReactionsForTargets("image", publishedImages.map((i) => i.publicId), null),
  ]);
  const imageReactions = Object.fromEntries(
    [...imageReactionStates].map(([id, state]) => [
      id,
      lovedTotal(state.counts),
    ]),
  );
  const counts = {
    ...profileCounts(),
    characters: publishedCharacters.length,
    images: publishedImages.length,
    personas: publishedPersonas.length,
    chats: publishedChats.length,
    reactions: reactionsReceived,
    remixes: family.remixes,
  };
  const joined = JOINED_FORMAT.format(new Date(profile.createdAt));

  // The §9 entity contract, hoisted so TrackEntityView and ShareSheet aggregate
  // on ONE key rather than two hand-built objects (rule 11).
  const entity: EntityViewProps = {
    entity_kind: "profile",
    // The stable aggregation key — §4's `bio` convention (target id =
    // userId). Analytics-only; the chip payloads elsewhere carry no id.
    entity_id: profile.id,
    entity_name: profile.name,
    creator_handle: profile.handle,
  };

  return (
    <PublicShell>
      <TrackEntityView entity={entity} />
      {/* pb-24 below lg: the mobile tab bar is fixed over the page, and an empty
          tab's single action would sit under it on a short profile. */}
      <main className="mx-auto w-full max-w-5xl px-4 pb-24 pt-6 sm:pt-8 lg:px-8 lg:pb-12">
        {/* ── Header: avatar · name @handle · joined · counts (wireframe §02) ── */}
        <section className="flex flex-col items-center gap-5 text-center sm:flex-row sm:items-start sm:gap-7 sm:text-left">
          {/* §10.2 pick-only avatar (slice 3a): a provenance-verified generated
              image, or the initials fallback. Own view mounts the picker. */}
          <ProfileAvatar
            name={profile.name || profile.handle}
            avatarUrl={profile.avatarHash ? imagePath(profile.avatarHash) : null}
            isOwn={isOwn}
          />

          <div className="flex min-w-0 flex-1 flex-col gap-4">
            <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start sm:gap-3">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                {/* Own view has ONE edit vocabulary — a small pencil on the thing
                    it edits (avatar · name · bio, §02) — and no chips: the old
                    "THIS IS YOU" / "EDIT NAME" / "PERMANENT · LOCKED" boxes were
                    two labels and a button in near-identical clothes (M-11).
                    DESIGN-DEVIATION: no separate "Edit profile" button — its two
                    constituent edits ARE these pencils, and a combined modal
                    would be a new feature, not a restyle. */}
                <div className="flex items-center justify-center gap-1 sm:justify-start">
                  {/* Balances the pencil so the name stays optically centred
                      on a phone. */}
                  {isOwn ? <span aria-hidden className="size-7 shrink-0 sm:hidden" /> : null}
                  <h1 className="min-w-0 truncate text-2xl font-bold -tracking-[0.01em]">
                    {profile.name}
                  </h1>
                  {isOwn ? <EditNameButton currentName={profile.name} /> : null}
                </div>
                <div className="flex items-center justify-center gap-1.5 sm:justify-start">
                  {/* Template string on purpose — "@"+{expr} SSRs as two text
                      nodes split by a <!-- --> comment. */}
                  <span className="font-mono text-sm text-muted-foreground">{`@${profile.handle}`}</span>
                  {isOwn ? (
                    // The handle is the one identity piece with NO edit path,
                    // anywhere (§2) — say so, quietly, instead of leaving a gap.
                    <span
                      role="img"
                      aria-label="Your handle is permanent"
                      title="Your handle is permanent"
                      className="flex text-muted-foreground/60"
                    >
                      <Lock aria-hidden className="h-3 w-3" />
                    </span>
                  ) : null}
                </div>
                <p className="text-[11.5px] text-muted-foreground/80">
                  {isOwn ? (
                    <>
                      <span className="font-medium text-primary">This is you</span>
                      {" · "}
                    </>
                  ) : null}
                  Joined {joined}
                </p>
              </div>

              {/* §02's action row: the one Share button, then the quiet ⋯ that
                  carries "Report profile" (the bio is UGC). No report on your
                  own profile — you cannot report yourself. */}
              <div className="flex shrink-0 items-center gap-2">
                <ShareSheet
                  path={profileUrl(profile.handle)}
                  ogPath={ogImageUrl("u", profile.handle)}
                  title={`${profile.name} (@${profile.handle})`}
                  label="profile"
                  entity={entity}
                />
                {!isOwn ? (
                  <ReportMenu
                    targetKind="bio"
                    // §4: a bio's target id is the USER id — it's UGC hanging
                    // off the profile, not a row with a public id of its own.
                    targetId={profile.id}
                    targetLabel="profile"
                    signedIn={!!session?.user}
                    returnTo={profileUrl(profile.handle)}
                  />
                ) : null}
              </div>
            </div>

            {/* Counts of PUBLISHED content only (see profileCounts). Every one
                is real since 5c filled the last zero. */}
            <div className="flex flex-wrap items-stretch justify-center gap-x-4 gap-y-3 sm:justify-start sm:gap-x-6">
              <Stat value={counts.characters} label="Characters" />
              <Stat value={counts.chats} label="Chats" />
              <Stat value={counts.images} label="Images" />
              <Stat value={counts.personas} label="Personas" />
              {/* The rule that fences the content counts off from the aggregate
                  — desktop only: on the wrapped mobile row it would trail the
                  end of a line instead of separating anything (§02 mobile draws
                  a single uninterrupted count row). */}
              <span aria-hidden className="hidden w-px self-stretch bg-border sm:block" />
              {/* "received" is dropped on a phone so the five counts stay on
                  ONE row down to 320px (it wrapped alone onto a second line). */}
              <Stat
                value={counts.reactions}
                label={
                  <>
                    Reactions<span className="hidden sm:inline"> received</span>
                  </>
                }
                tone="primary"
              />
              {/* H5 — the downstream aggregate joins the headline, and ONLY when
                  there is one: this number exists to make "someone remixed my
                  character" read as reach, not theft. */}
              {counts.remixes > 0 ? (
                <Stat value={counts.remixes} label="↗ remixes by others" tone="remix" />
              ) : null}
            </div>

            {/* ── Bio (slice 3b) — public UGC, so it ships WITH its report
                affordance (the ⋯ in the action row above, §2). Rendered
                server-side like everything else on this page; the link is
                rel-hardened because it points wherever a stranger typed.
                Own view wears §02's dashed edit frame; a visitor sees the plain
                statement. ── */}
            {profile.bio || profile.bioLink ? (
              // Own view = the visitor's view plus the pencil. (It used to wear
              // a dashed frame with an "EDIT BIO" chip inside.)
              <div className="flex max-w-[640px] items-start justify-center gap-1 sm:justify-start">
                <div className="flex min-w-0 flex-col items-center gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                  {profile.bio ? (
                    <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-foreground/85">
                      {profile.bio}
                    </p>
                  ) : null}
                  {profile.bioLink ? (
                    <a
                      href={profile.bioLink}
                      target="_blank"
                      rel="noopener noreferrer nofollow ugc"
                      className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border px-2.5 py-0.5 hover:bg-secondary/50"
                    >
                      <span aria-hidden className="text-[10px] text-muted-foreground">
                        ↗
                      </span>
                      <span className="truncate font-mono text-[11px] text-primary">
                        {profile.bioLink.replace(/^https?:\/\//, "")}
                      </span>
                    </a>
                  ) : null}
                </div>
                {isOwn ? (
                  <span className="-my-1 shrink-0">
                    <EditBioButton currentBio={profile.bio} currentLink={profile.bioLink} />
                  </span>
                ) : null}
              </div>
            ) : isOwn ? (
              // No bio yet: EditBioButton renders the one tappable invitation.
              <EditBioButton currentBio={profile.bio} currentLink={profile.bioLink} />
            ) : null}
          </div>
        </section>

        {/* ── Tabs — all four live: personas (3a), chats (4a), characters (5b),
            images (5c) (wireframe §03) ── */}
        <ProfileTabs
          active={activeTab}
          sort={activeSort}
          basePath={profileUrl(profile.handle)}
          handle={profile.handle}
          displayName={profile.name}
          isOwn={isOwn}
          counts={counts}
          personas={publishedPersonas}
          chats={publishedChats}
          characters={publishedCharacters}
          images={publishedImages}
          imageReactions={imageReactions}
        />
      </main>
    </PublicShell>
  );
}
