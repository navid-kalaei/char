import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getSession } from "@/lib/auth/current-user";
import { checkHandle } from "@/lib/community/validators";
import { getPublicProfile, profileCounts, type PublicProfile } from "@/lib/community/profiles";
import { listPublishedForUser } from "@/lib/community/published-personas";
import { listPublishedChatsForUser } from "@/lib/community/published-chats";
import { listPublishedCharactersForUser } from "@/lib/characters/published-cards";
import { listPublishedImagesForUser } from "@/lib/community/published-images";
import { familyStats } from "@/lib/community/remix";
import { countReactionsForTargets } from "@/lib/community/reactions";
import { ogImageUrl, profileUrl } from "@/lib/community/urls";
import { ogMetadata } from "@/lib/community/og";
import type { EntityViewProps } from "@/lib/community/analytics";
import { ShareSheet } from "@/components/community/share-sheet";
import { imagePath } from "@/lib/images/urls";
import { PublicShell } from "@/components/public-shell";
import { TrackEntityView } from "@/components/community/track-entity-view";
import { ReportMenu } from "@/components/community/report-modal";
import { ProfileTabs } from "./profile-tabs";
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

type PageProps = { params: Promise<{ handle: string }> };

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

export async function generateMetadata(props: PageProps): Promise<Metadata> {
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

/** One headline stat — number over label, per the wireframe counts row. */
function Stat({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex flex-col items-center gap-0.5 sm:items-start">
      <span className="text-lg font-semibold leading-none tabular-nums">{value}</span>
      <span className="text-[11px] text-muted-foreground">{label}</span>
    </div>
  );
}

export default async function ProfilePage(props: PageProps) {
  const { handle } = await props.params;
  const profile = await resolveProfile(handle);
  if (!profile) notFound();

  const session = await getSession();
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
  const [reactionsReceived, family] = await Promise.all([
    countReactionsForTargets("persona", publishedPersonas.map((p) => p.publicId)),
    // H5: ONE recursive walk seeded with every character they published, so the
    // headline includes what their work grew into downstream — "look what I
    // started" instead of "I got robbed". Character reactions join the
    // reactions stat with slice 6's counting infrastructure.
    familyStats(publishedCharacters.map((c) => c.publicId)),
  ]);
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
      <main className="mx-auto w-full max-w-5xl px-4 pb-12 pt-8 lg:px-8">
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
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 sm:justify-start">
                <h1 className="min-w-0 truncate text-2xl font-semibold -tracking-[0.02em]">
                  {profile.name}
                </h1>
                {isOwn ? (
                  <span className="rounded-md border border-border bg-secondary px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    This is you
                  </span>
                ) : null}
                {/* A profile is a share target too (retention wireframe §5d) —
                    and the one surface where the OWNER is the likeliest sharer. */}
                <ShareSheet
                  path={profileUrl(profile.handle)}
                  ogPath={ogImageUrl("u", profile.handle)}
                  title={`${profile.name} (@${profile.handle})`}
                  label="profile"
                  entity={entity}
                  className="sm:ml-auto"
                />
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-start">
                {/* Template string on purpose — "@"+{expr} SSRs as two text
                    nodes split by a <!-- --> comment. */}
                <span className="text-[15px] text-muted-foreground">{`@${profile.handle}`}</span>
                {isOwn ? (
                  // The handle is the one identity piece with NO edit path,
                  // anywhere (§2) — say so instead of leaving a gap.
                  <span className="rounded-md border border-dashed border-border px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted-foreground/70">
                    permanent · locked
                  </span>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground/80">Joined {joined}</p>
            </div>

            {/* ── Bio (slice 3b) — public UGC, so it ships WITH its report
                affordance (§2). Rendered server-side like everything else on
                this page; the link is rel-hardened because it points wherever a
                stranger typed. ── */}
            {profile.bio || profile.bioLink ? (
              <div className="flex flex-col items-center gap-1.5 sm:items-start">
                <div className="flex max-w-prose items-start gap-2">
                  {profile.bio ? (
                    <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
                      {profile.bio}
                    </p>
                  ) : null}
                  {!isOwn ? (
                    <ReportMenu
                      targetKind="bio"
                      // §4: a bio's target id is the USER id — it's UGC hanging
                      // off the profile, not a row with a public id of its own.
                      targetId={profile.id}
                      targetLabel="bio"
                      signedIn={!!session?.user}
                      returnTo={profileUrl(profile.handle)}
                      className="shrink-0"
                    />
                  ) : null}
                </div>
                {profile.bioLink ? (
                  <a
                    href={profile.bioLink}
                    target="_blank"
                    rel="noopener noreferrer nofollow ugc"
                    className="max-w-full truncate text-sm text-primary underline underline-offset-4 hover:text-primary/80"
                  >
                    {profile.bioLink.replace(/^https?:\/\//, "")}
                  </a>
                ) : null}
              </div>
            ) : null}

            {/* Counts of PUBLISHED content only (see profileCounts). Every one
                is real since 5c filled the last zero. */}
            <div className="flex flex-wrap items-stretch justify-center gap-x-7 gap-y-3 sm:justify-start">
              <Stat value={counts.characters} label="Characters" />
              <Stat value={counts.chats} label="Chats" />
              <Stat value={counts.images} label="Images" />
              <Stat value={counts.personas} label="Personas" />
              <span aria-hidden className="w-px self-stretch bg-border" />
              <Stat value={counts.reactions} label="♥ reactions received" />
              {/* H5 — the downstream aggregate joins the headline, and ONLY when
                  there is one: this number exists to make "someone remixed my
                  character" read as reach, not theft. */}
              {counts.remixes > 0 ? (
                <Stat value={counts.remixes} label="↗ remixes by others" />
              ) : null}
            </div>

            {isOwn ? (
              <div className="flex flex-wrap justify-center gap-2 sm:justify-start">
                <EditNameButton currentName={profile.name} />
                <EditBioButton currentBio={profile.bio} currentLink={profile.bioLink} />
              </div>
            ) : null}
          </div>
        </section>

        {/* ── Tabs — all four live: personas (3a), chats (4a), characters (5b),
            images (5c) (wireframe §03) ── */}
        <ProfileTabs
          displayName={profile.name}
          isOwn={isOwn}
          counts={counts}
          personas={publishedPersonas}
          chats={publishedChats}
          characters={publishedCharacters}
          images={publishedImages}
        />
      </main>
    </PublicShell>
  );
}
