// Server-only assembler for the studio room: everything the page needs in one
// Promise.all, passed down as props/fallbackData (derive on the server over
// client effects). Session resolution is get-or-create — the chat room's
// precedent — so the client always has a session to post turns at.

import { listCharacters, getCharacterById } from "@/lib/characters/characters";
import { characterSearchText } from "@/lib/characters/search-text";
import { getResumeInfoMap } from "@/lib/chat/chats";
import { ensureStudioFreeGrant } from "@/lib/billing/promo/studio-free-grant";
import { reportError } from "@/lib/report-error";
import { publicCharacterForLineage } from "@/lib/community/published-images";
import { characterUrl } from "@/lib/community/urls";
import { getPublicImageCatalog } from "@/lib/images/image-catalog";
import { listUserImages } from "@/lib/images/library";
import { readSettings } from "@/lib/settings/settings";
import { MS_PER_DAY, displayNowMs } from "@/lib/now";
import { SUGGESTION_CHIP_COUNT, sampleSuggestionChips, seededRandom } from "@/lib/studio/suggestion-chips";
import { STUDIO_COMMUNITY_HOME_ROWS, studioCommunityPage } from "@/lib/studio/studio-community";
import {
  createStudioSession,
  getActiveStudioSession,
  getStudioSessionTurns,
  listStudioSessions,
  resolveStudioSession,
  sessionToWire,
  setStudioActive,
  type StudioSessionRow,
} from "@/lib/studio/sessions";
import { characterLineage, db } from "@/db/index";
import { studioSession } from "@/db/schema/studio";
import { generatedImage } from "@/db/schema/images";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import type { GeneratedImageView, PublicImageModel } from "@/lib/validators";
import type {
  StudioCharacterSummary,
  StudioCommunityList,
  StudioPickerCharacter,
  StudioSessionListItem,
  StudioSessionWire,
  StudioTurnWire,
} from "@/lib/studio/studio-schema";

const SNIPPET_LEN = 200;

export interface StudioRoomData {
  character: StudioCharacterSummary;
  session: StudioSessionWire;
  turns: StudioTurnWire[];
  sessions: StudioSessionListItem[];
  pickerCharacters: StudioPickerCharacter[];
  /** The first generable community characters (slice 4) and how many there
   *  are. Rule 13 discriminant: `null` = the read FAILED, `total: 0` =
   *  genuinely none opted in — a section that hides is honest only for the
   *  latter. Never let this optional shelf take the room down. */
  communityCharacters: StudioCommunityList | null;
  models: PublicImageModel[];
  quality: "standard" | "ultra";
  imagesPerTurn: number;
  /** Gallery-publish gate (slice 5c posture: a blocked Publish explains
   *  itself). `imagesAllowed` = this user may publish NEW images onto the
   *  public page (false for a holder when the creator's opt-in is off). */
  publish: { characterPublic: boolean; characterUrl?: string; imagesAllowed: boolean };
  /** The free-first-image entitlement (slice 5 polish) — true ONLY while an
   *  unspent grant actually exists (studio-free-grant.ts). The first-run CTA
   *  must never promise "free" when this is false. */
  freeFirstImage: boolean;
  /** Composer fallback chips: 2 human-written prompts, weight-sampled server-
   *  side per page load (suggestion-chips.ts) so SSR/hydration agree. */
  defaultChips: string[];
}

/** Newest studio-session activity per character, keyed by the character's humane
 *  REF — the id its consumer (`Character.id`) holds since §10 A2. Re-keyed here,
 *  at the producer, rather than translated at the call site: both ids are
 *  `string`, so a mismatch would silently read as "never used" instead of
 *  failing. The join also drops sessions whose lineage is gone. */
async function studioActivityMap(userId: string): Promise<Map<string, number>> {
  const rows = await db
    .select({
      ref: characterLineage.shortId,
      at: sql<number>`max(${studioSession.updatedAt})`,
    })
    .from(studioSession)
    .innerJoin(characterLineage, eq(characterLineage.id, studioSession.characterLineageId))
    .where(eq(studioSession.userId, userId))
    .groupBy(characterLineage.shortId)
    .orderBy(desc(sql`max(${studioSession.updatedAt})`));
  return new Map(rows.map((r) => [r.ref, Number(r.at)]));
}

/** Viewer-owned generated-image counts per lineage — the home cards' meta line
 *  ("12 images · 2h ago"). Covered by generated_image_user_created_idx. */
async function imageCountMap(userId: string): Promise<Map<string, number>> {
  // Ref-keyed, for the same reason as `studioActivityMap` above.
  const rows = await db
    .select({
      ref: characterLineage.shortId,
      n: sql<number>`count(*)`,
    })
    .from(generatedImage)
    .innerJoin(characterLineage, eq(characterLineage.id, generatedImage.characterLineageId))
    .where(eq(generatedImage.userId, userId))
    .groupBy(characterLineage.shortId);
  return new Map(rows.map((r) => [r.ref, Number(r.n)]));
}

/** The first `STUDIO_COMMUNITY_HOME_ROWS` opted-in community characters by the
 *  ranking every community list leads with, plus the size of the whole set —
 *  never the set itself, which grows with the platform (anything past these
 *  rows is a `GET /api/studio/community` request). Failure-isolated (rule 13):
 *  a broken catalog read reports and returns null — it must never 500 the
 *  studio itself. */
export async function loadCommunityCharacters(userId: string): Promise<StudioCommunityList | null> {
  try {
    const { items, total } = await studioCommunityPage(userId, {
      terms: [],
      chip: "all",
      sort: "popular",
      offset: 0,
      limit: STUDIO_COMMUNITY_HOME_ROWS,
    });
    return { items, total };
  } catch (err) {
    reportError("studio.community.list", err, { userId });
    return null;
  }
}

/** The home's "Recent work" strip: this many of the viewer's newest images,
 *  across every subject — one six-wide row on desktop. */
export const RECENT_WORK_COUNT = 6;

/** The viewer's newest images for the studio home, failure-isolated like the
 *  community read (rule 13): `null` = the read FAILED (the section says so and
 *  points at My images), `[]` = nothing generated yet (the section hides). */
export async function loadRecentImages(userId: string): Promise<GeneratedImageView[] | null> {
  try {
    return await listUserImages(userId, { kind: "all" }, RECENT_WORK_COUNT);
  } catch (err) {
    reportError("studio.recent.list", err, { userId });
    return null;
  }
}

export async function loadPickerCharacters(userId: string): Promise<StudioPickerCharacter[]> {
  const [characters, resume, studioAt, counts] = await Promise.all([
    listCharacters(userId),
    getResumeInfoMap(userId),
    studioActivityMap(userId),
    imageCountMap(userId),
  ]);
  return characters
    .filter((c) => !c.archived)
    .map((c) => ({
      ref: c.id,
      name: c.name,
      avatarPath: c.avatarPath,
      favorite: c.favorite,
      lastUsedAt: Math.max(studioAt.get(c.id) ?? 0, resume.get(c.id)?.at ?? 0),
      studioUsedAt: studioAt.get(c.id) ?? 0,
      imageCount: counts.get(c.id) ?? 0,
      searchText: characterSearchText(c),
    }));
}

/**
 * Assemble the whole room for /studio/[characterRef]/[sessionRef]. Returns null
 * when the character or session doesn't resolve UNDER this user (page 404s).
 */
export async function loadStudioRoom(
  userId: string,
  lineageId: string,
  sessionRef: string,
): Promise<StudioRoomData | null> {
  const [character, session] = await Promise.all([
    getCharacterById(userId, lineageId),
    resolveStudioSession(userId, sessionRef),
  ]);
  if (!character || !session || session.characterLineageId !== lineageId) return null;

  const [turns, list, pickerCharacters, communityCharacters, models, settings, landing, freeGrant] =
    await Promise.all([
      getStudioSessionTurns(userId, session),
      listStudioSessions(userId, lineageId),
      loadPickerCharacters(userId),
      loadCommunityCharacters(userId),
      getPublicImageCatalog(),
      readSettings(userId),
      publicCharacterForLineage(userId, lineageId),
      ensureStudioFreeGrant(userId),
      // Visiting a session makes it the character's active one (resume target).
      setStudioActive(userId, lineageId, session.id),
    ]);

  return {
    character: {
      ref: character.id,
      lineageId,
      name: character.name,
      avatarPath: character.avatarPath,
      avatarHash: character.avatarHash ?? null,
      descriptionSnippet: character.description.slice(0, SNIPPET_LEN),
    },
    session: sessionToWire(session),
    turns,
    sessions: list.sessions,
    pickerCharacters,
    communityCharacters,
    models,
    quality: settings.studioQuality,
    imagesPerTurn: settings.studioImagesPerTurn,
    publish: {
      characterPublic: landing !== null,
      imagesAllowed: landing?.imagesAllowed ?? false,
      ...(landing ? { characterUrl: characterUrl(landing.publicId, character.name) } : {}),
    },
    freeFirstImage: freeGrant.eligible,
    // Seeded by the session's URL ref (stable across databases) + the display
    // day: one session shows the same fallback chips all day.
    defaultChips: sampleSuggestionChips(
      SUGGESTION_CHIP_COUNT,
      seededRandom(`${sessionRef}:${Math.floor(displayNowMs() / MS_PER_DAY)}`),
    ),
  };
}

/** Resume-or-create for /studio/[characterRef]: the session the bare character
 *  URL should land on. */
export async function activeOrNewSession(
  userId: string,
  lineageId: string,
): Promise<StudioSessionRow> {
  const active = await getActiveStudioSession(userId, lineageId);
  return active ?? (await createStudioSession(userId, lineageId));
}
