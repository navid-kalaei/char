// The viewer's OWN generated images: listing, deletion, and the §10.3 crossover
// (an image picked as an avatar is COPIED into the avatar store — its own
// `avatarKey(hash)` blob-store object, never the gallery master — so deleting
// the image can never break a card version's avatar).
//
// Every function here takes `userId` first and scopes on it — this is the whole
// isolation surface for slice 2c (fragility rule 6). A foreign or absent id is
// the SAME miss, so a cross-user probe is indistinguishable from a typo.
//
// `refuse`d rows are excluded everywhere: they exist only as the abuse trail
// (image-generator.md §5·11), their bytes are already purged, and they are not
// part of the provenance registry.

import { and, asc, count, desc, eq, exists, getTableColumns, inArray, isNull, ne, not, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db/index";
import type { PgSelect } from "drizzle-orm/pg-core";
import { generatedImage } from "@/db/schema/images";
import { publishedImage } from "@/db/schema/community";
import { characterCard, characterLineage } from "@/db/schema/character";
import { persona } from "@/db/schema/persona";
import { chat as chatTable } from "@/db/schema/chat";
import { characterAvatarUrl } from "@/lib/api-urls";
import { getBlob } from "@/lib/images/blobs";
import { deleteBlobIfUnreferenced } from "@/lib/images/store";
import {
  liveOnly as livePublishedImage,
  publishedImageIdsFor,
  tombstoneOwnPublishedImage,
} from "@/lib/community/published-images";
import type { ImageSort, ImageSubject, PublishedFilter } from "@/lib/images/arrange";
import { assertNever } from "@/lib/utils";
import { readReactionsForTargets } from "@/lib/community/reactions";
import { lovedTotal } from "@/lib/community/types";
import { countCommentsForTargets } from "@/lib/community/comments";
import { publishedImageUrl } from "@/lib/community/urls";
import { imageTierUrls } from "@/lib/images/urls";
import { getPublicImageCatalog } from "@/lib/images/image-catalog";
import { getCharacterById, characterToCardInput, updateCharacterCard } from "@/lib/characters/characters";
import { setMemberReferenceImage } from "@/lib/characters/creator-store";
import { getPersona, saveAvatar } from "@/lib/personas/personas";
import type { GeneratedImageView } from "@/lib/validators";
import { activeHoldForHash, assertNotHeld, LegalHoldError } from "@/lib/community/legal-hold";

/**
 * How many images one listing returns. The library strip and the pick-from-
 * existing grid both render everything they're given, so this is the real cap on
 * what a heavy user sees — generous, but bounded so the payload can't grow
 * without limit.
 * ponytail: a flat cap, no pagination — 200 images is ~$4 of generation; add
 * paging when a real user passes it.
 */
export const IMAGE_LIST_LIMIT = 200;

/** Which of the viewer's images to list. `all` powers the profile-avatar picker
 *  (§10.2 — pick from ANY subject); the two subject scopes power the character
 *  library strip and the persona avatar modal. */
export type ImageScope =
  | { kind: "character"; characterLineageId: string }
  | { kind: "persona"; personaId: string }
  | { kind: "all" };

export async function listUserImages(
  userId: string,
  scope: ImageScope,
  /** Newest-first cap. The studio home's "Recent work" strip asks for a
   *  handful; every library view keeps the default. */
  limit: number = IMAGE_LIST_LIMIT,
): Promise<GeneratedImageView[]> {
  const subjectFilter =
    scope.kind === "character"
      ? eq(generatedImage.characterLineageId, scope.characterLineageId)
      : scope.kind === "persona"
        ? eq(generatedImage.personaId, scope.personaId)
        : undefined;

  const rows = await db
    .select()
    .from(generatedImage)
    .where(
      and(
        eq(generatedImage.userId, userId),
        ne(generatedImage.screenVerdict, "refuse"),
        ...(subjectFilter ? [subjectFilter] : []),
      ),
    )
    .orderBy(desc(generatedImage.createdAt))
    .limit(limit);
  return toImageViews(userId, rows);
}

// ── My images, paged in SQL (mobile M-24) ───────────────────────────────────

/** A subject's label: the character card's name, else the persona's. */
const subjectName = sql<string | null>`coalesce(${characterCard.card}->>'name', ${persona.name})`;

/** Join each image to its subject: character lineage (+ its card, for the
 *  name) or persona, each scoped to the viewer. */
function joinSubjects<T extends PgSelect>(qb: T, userId: string) {
  return qb
    .leftJoin(
      characterLineage,
      and(eq(characterLineage.id, generatedImage.characterLineageId), eq(characterLineage.userId, userId)),
    )
    .leftJoin(characterCard, eq(characterCard.cardId, characterLineage.currentCardId))
    .leftJoin(persona, and(eq(persona.id, generatedImage.personaId), eq(persona.userId, userId)));
}

/** The viewer's listable images, filtered by `subject` / `published` — ONE
 *  predicate for the page read, its count and the subject list, so they can
 *  never disagree. Needs `joinSubjects`. */
function myImagesWhere(userId: string, filters: { subject: string | null; published: PublishedFilter }) {
  const publishedNow = exists(
    db
      .select({ one: sql`1` })
      .from(publishedImage)
      .where(
        and(
          eq(publishedImage.sourceImageId, generatedImage.id),
          eq(publishedImage.publisherUserId, userId),
          livePublishedImage(),
        ),
      ),
  );
  let published: SQL | undefined;
  switch (filters.published) {
    case "all":
      published = undefined;
      break;
    case "published":
      published = publishedNow;
      break;
    case "unpublished":
      published = not(publishedNow);
      break;
    default:
      return assertNever(filters.published);
  }
  return and(
    eq(generatedImage.userId, userId),
    ne(generatedImage.screenVerdict, "refuse"),
    filters.subject === null
      ? undefined
      : or(eq(characterLineage.shortId, filters.subject), eq(persona.shortId, filters.subject)),
    published,
  );
}

/**
 * One page of My images, sorted, filtered and paged in SQL (mobile M-24). The
 * page used to fetch the newest 200 and arrange them in the browser, so an
 * older image, and every filter over it, was silently out of reach.
 */
export async function listImagePage(
  userId: string,
  view: { sort: ImageSort; subject: string | null; published: PublishedFilter },
  { offset, limit }: { offset: number; limit: number },
): Promise<{ items: GeneratedImageView[]; total: number }> {
  const filters = { subject: view.subject, published: view.published };
  let order: SQL[];
  switch (view.sort) {
    case "newest":
      order = [desc(generatedImage.createdAt), desc(generatedImage.id)];
      break;
    case "oldest":
      order = [asc(generatedImage.createdAt), asc(generatedImage.id)];
      break;
    case "az":
      // A subject-less image (its character was deleted) sorts LAST, and each
      // subject's own images stay newest-first.
      order = [sql`lower(${subjectName}) asc nulls last`, desc(generatedImage.createdAt), desc(generatedImage.id)];
      break;
    default:
      return assertNever(view.sort);
  }
  const where = myImagesWhere(userId, filters);
  const [rows, totals] = await Promise.all([
    joinSubjects(db.select(getTableColumns(generatedImage)).from(generatedImage).$dynamic(), userId)
      .where(where)
      .orderBy(...order)
      .limit(limit)
      .offset(offset),
    joinSubjects(db.select({ n: count() }).from(generatedImage).$dynamic(), userId).where(where),
  ]);
  return { items: await toImageViews(userId, rows), total: totals[0]?.n ?? 0 };
}

/** Every subject the viewer has images of, A→Z — the subject filter's options
 *  (it used to be derived from the newest 200 only). */
export async function listImageSubjects(userId: string): Promise<ImageSubject[]> {
  const ref = sql<string | null>`coalesce(${characterLineage.shortId}, ${persona.shortId})`;
  const rows = await joinSubjects(db.select({ ref, name: subjectName }).from(generatedImage).$dynamic(), userId)
    .where(myImagesWhere(userId, { subject: null, published: "all" }))
    .groupBy(ref, subjectName)
    .orderBy(sql`lower(${subjectName})`, ref);
  return rows.flatMap((r) => (r.ref !== null && r.name !== null ? [{ ref: r.ref, name: r.name }] : []));
}

/** The unfiltered library at a glance: how many images, and the newest one's
 *  time (the sidebar's unseen dot clears to it). */
export async function imageLibrarySummary(userId: string): Promise<{ total: number; newestAt: number }> {
  const rows = await db
    .select({ n: count(), newestAt: sql<number | null>`max(${generatedImage.createdAt})`.mapWith(Number) })
    .from(generatedImage)
    .where(and(eq(generatedImage.userId, userId), ne(generatedImage.screenVerdict, "refuse")));
  return { total: rows[0]?.n ?? 0, newestAt: rows[0]?.newestAt ?? 0 };
}

/** Shape stored image rows into the wire view: model, publication + its social
 *  tallies, subject refs/names and the chat anchor, each batched once. */
async function toImageViews(
  userId: string,
  rows: (typeof generatedImage.$inferSelect)[],
): Promise<GeneratedImageView[]> {
  // Resolve display names + prices ONCE against the live roster. A model that has
  // since been disabled or removed yields nulls — the image still lists, just
  // without the "Made with X · $0.02" line. Dropping it would turn a roster edit
  // into silent data loss in the UI.
  const catalog = await getPublicImageCatalog().catch(() => []);
  const byId = new Map(catalog.map((m) => [m.id, m]));
  // Slice 5c: which of these are already published, in ONE query for the page —
  // then the publications' live social tallies, batched the same way. The
  // library never mounts the social components; it only reports the numbers and
  // links to the public page where the thread actually lives.
  const published = await publishedImageIdsFor(userId, rows.map((r) => r.id));
  const publicIds = [...published.values()].map((p) => p.publicId);
  const [reactionsByTarget, commentsByTarget] = await Promise.all([
    readReactionsForTargets("image", publicIds, null),
    countCommentsForTargets("image", publicIds),
  ]);
  // Humane URL refs + display names for the subject lineages — one batched
  // lookup. The name rides along because the library's A→Z sort and its filter
  // chips group by subject, and the client has nothing else to group on.
  const lineageIds = [
    ...new Set(rows.map((r) => r.characterLineageId).filter((v): v is string => v !== null)),
  ];
  const shortRows = lineageIds.length
    ? await db
        .select({
          id: characterLineage.id,
          shortId: characterLineage.shortId,
          name: sql<string | null>`${characterCard.card}->>'name'`,
        })
        .from(characterLineage)
        .innerJoin(characterCard, eq(characterCard.cardId, characterLineage.currentCardId))
        .where(and(eq(characterLineage.userId, userId), inArray(characterLineage.id, lineageIds)))
    : [];
  const shortByLineage = new Map(shortRows.map((r) => [r.id, r.shortId]));
  const nameByLineage = new Map(shortRows.map((r) => [r.id, r.name]));

  // The persona-rooted images (§10.2 avatars) need the same name, from the other
  // table — otherwise they'd be the one group the chips can't reach.
  const personaIds = [
    ...new Set(rows.map((r) => r.personaId).filter((v): v is string => v !== null)),
  ];
  const personaRows = personaIds.length
    ? await db
        .select({ id: persona.id, shortId: persona.shortId, name: persona.name })
        .from(persona)
        .where(and(eq(persona.userId, userId), inArray(persona.id, personaIds)))
    : [];
  const nameByPersona = new Map(personaRows.map((r) => [r.id, r.name]));
  const shortByPersona = new Map(personaRows.map((r) => [r.id, r.shortId]));

  // The chat anchors (0096): humane refs for the chats these were asked in,
  // userId-scoped like every other ref here. An anchor whose chat is gone
  // reads as null (the FK already SET NULLs it; this covers a race).
  const chatIds = [...new Set(rows.map((r) => r.chatId).filter((v): v is string => v !== null))];
  const chatRows = chatIds.length
    ? await db
        .select({ id: chatTable.id, shortId: chatTable.shortId })
        .from(chatTable)
        .where(and(eq(chatTable.userId, userId), inArray(chatTable.id, chatIds)))
    : [];
  const shortByChat = new Map(chatRows.map((r) => [r.id, r.shortId]));

  // Whose CURRENT portrait is a copy of each image (§10.3) — the delete confirms
  // warn with these names, because deleting the row drops the §10.2 provenance
  // the publish gate reads. Driven from the user's lineages (user index), the
  // card by PK; live lineages only.
  const hashes = [...new Set(rows.map((r) => r.hash))];
  const avatarRows = hashes.length
    ? await db
        .select({
          hash: characterCard.avatarHash,
          name: sql<string | null>`${characterCard.card}->>'name'`,
        })
        .from(characterLineage)
        .innerJoin(characterCard, eq(characterCard.cardId, characterLineage.currentCardId))
        .where(
          and(
            eq(characterLineage.userId, userId),
            isNull(characterLineage.deletedAt),
            inArray(characterCard.avatarHash, hashes),
          ),
        )
    : [];
  const avatarForByHash = new Map<string, string[]>();
  for (const a of avatarRows) {
    if (!a.hash) continue;
    avatarForByHash.set(a.hash, [...(avatarForByHash.get(a.hash) ?? []), a.name ?? "a character"]);
  }

  return rows.map((r) => {
    const model = byId.get(r.modelId);
    const publication = published.get(r.id);
    const reactionState = publication
      ? reactionsByTarget.get(publication.publicId)
      : undefined;
    return {
      // §10 A2: the client-visible image id IS the humane short ref — every
      // `/api/images/…` call and the §10.3 avatar crossover address it by this.
      // The uuid PK stays internal (publication joins, `studio_turn.image_ids`).
      id: r.shortId,
      hash: r.hash,
      ...imageTierUrls(r.hash),
      modelId: r.modelId,
      modelName: model?.name ?? null,
      priceMicroPerImage: model?.priceMicroPerImage ?? null,
      // The USER's words, never the stored render prompt (VT-100).
      prompt: r.userPrompt,
      negative: r.negative,
      explicit: r.explicit,
      characterRef: r.characterLineageId
        ? (shortByLineage.get(r.characterLineageId) ?? null)
        : null,
      // The (key, label) pair the `/images?subject=` filter runs on. Both halves
      // resolve from whichever of the two subject tables owns this row.
      subjectRef:
        (r.characterLineageId ? shortByLineage.get(r.characterLineageId) : null) ??
        (r.personaId ? shortByPersona.get(r.personaId) : null) ??
        null,
      subjectName:
        (r.characterLineageId ? nameByLineage.get(r.characterLineageId) : null) ??
        (r.personaId ? nameByPersona.get(r.personaId) : null) ??
        null,
      createdAt: r.createdAt,
      anchor: (() => {
        const chatRef = r.chatId ? shortByChat.get(r.chatId) : undefined;
        return chatRef && r.anchorIndex != null ? { chatRef, afterIndex: r.anchorIndex } : null;
      })(),
      published: publication
        ? {
            id: publication.publicId,
            url: publishedImageUrl(publication.publicId),
            reactions: lovedTotal(reactionState?.counts ?? {}),
            comments: commentsByTarget.get(publication.publicId) ?? 0,
          }
        : null,
      avatarFor: avatarForByHash.get(r.hash) ?? [],
    };
  });
}

export interface OwnedImageRow {
  id: string;
  hash: string;
  /** Catalog model the image was rendered on — the studio's default-reference
   *  gate requires the turn's model to match it (img2img across checkpoints
   *  does not carry identity). */
  modelId: string;
  characterLineageId: string | null;
  personaId: string | null;
  /** Raw params jsonb — safeParse with generatedImageParamsSchema at use sites. */
  params: unknown;
  prompt: string;
  /** The words the user typed — see `generated_image.user_prompt`. */
  userPrompt: string | null;
}

/** One of the viewer's own, non-refused images — or null (foreign id and absent
 *  id are the same answer). Exported for the studio's ↪ Reference flow: this is
 *  the ONE id-keyed "is this image mine and usable?" gate (refused excluded). */
/** One of the viewer's images by its humane SHORT ref (§10 A2) — the CLIENT
 *  boundary. userId-scoped, so a foreign ref answers exactly like an unknown
 *  one (A10). Use `findUserImageById` for a row the server already resolved. */
export async function findUserImage(userId: string, ref: string): Promise<OwnedImageRow | null> {
  const rows = await db
    .select({
      id: generatedImage.id,
      hash: generatedImage.hash,
      modelId: generatedImage.modelId,
      characterLineageId: generatedImage.characterLineageId,
      personaId: generatedImage.personaId,
      params: generatedImage.params,
      prompt: generatedImage.prompt,
      userPrompt: generatedImage.userPrompt,
    })
    .from(generatedImage)
    .where(
      and(
        eq(generatedImage.shortId, ref),
        eq(generatedImage.userId, userId),
        ne(generatedImage.screenVerdict, "refuse"),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * The same read keyed on the INTERNAL id — for server code that already holds a
 * resolved row (a stored `studio_turn.reference_image_id`, a queued job), where
 * round-tripping through the humane ref would be a lookup to undo a lookup.
 *
 * Still userId-scoped: internal or not, a row is only ever read for its owner.
 */
export async function findUserImageById(userId: string, id: string): Promise<OwnedImageRow | null> {
  const rows = await db
    .select({
      id: generatedImage.id,
      hash: generatedImage.hash,
      modelId: generatedImage.modelId,
      characterLineageId: generatedImage.characterLineageId,
      personaId: generatedImage.personaId,
      params: generatedImage.params,
      prompt: generatedImage.prompt,
      userPrompt: generatedImage.userPrompt,
    })
    .from(generatedImage)
    .where(
      and(
        eq(generatedImage.id, id),
        eq(generatedImage.userId, userId),
        ne(generatedImage.screenVerdict, "refuse"),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Hard-delete one private image (§10.3: private images are freely deletable) and
 * purge its bytes iff nothing else references the hash. Returns false when the
 * image isn't the viewer's — the caller maps that to a 404.
 *
 * Deliberately NOT a soft delete: an unpublished image is leaf content with no
 * chains derived from it, and a row kept around would stay in the provenance
 * registry, which would let a "deleted" image still authorize a publish.
 */
export async function deleteUserImage(userId: string, ref: string): Promise<boolean> {
  await assertNotHeld(userId, "deleteUserImage");
  const image = await findUserImage(userId, ref);
  if (!image) return false;
  // A hold narrowed to this one image (no account hold) protects it too.
  if (await activeHoldForHash(image.hash)) throw new LegalHoldError("deleteUserImage");
  await db
    .delete(generatedImage)
    .where(and(eq(generatedImage.shortId, ref), eq(generatedImage.userId, userId)));
  // Slice 5c: deleting the private image takes its gallery publication with it.
  // The publication is the SAME bytes — leaving it live would keep serving what
  // the user just deleted — and §10.3 makes published gallery images deletable
  // anyway; this is that path, reached from the other end. Tombstone, never a
  // row delete: its comments and reactions keep their anchor and the direct URL
  // renders a stub. It also purges the edge and drops the object if nothing else
  // references it, which is why the unconditional purge below is not enough.
  // Keyed on the INTERNAL id — `published_image` joins the generated_image PK,
  // not the humane ref the caller handed in.
  const publication = (await publishedImageIdsFor(userId, [image.id])).get(image.id);
  if (publication) await tombstoneOwnPublishedImage(userId, publication.publicId);
  // After the row is gone: any remaining non-refused row on this hash (a twin
  // in another subject, or another user's identical bytes) keeps the object.
  await deleteBlobIfUnreferenced(image.hash);
  return true;
}

/** Where a picked image's bytes are copied to. The image's own subject and the
 *  avatar target are independent on purpose — the profile/persona pickers
 *  (slices 3a/3) pull from ALL of a user's images, any subject. */
export type AvatarTarget =
  | { kind: "character"; characterLineageId: string }
  // A persona is addressed by its ref end to end now (§10 A2), so this arm needs
  // no resolve step above it — the store read is already userId-scoped.
  | { kind: "persona"; personaRef: string };

export type ApplyAvatarResult =
  | {
      ok: true;
      kind: "character";
      avatarUrl: string;
      version: number | null;
      changed: boolean;
      /** The card snapshot the avatar now lives on (the one just appended, or
       *  the unchanged current one) — the editor's next optimistic-concurrency
       *  base, so applying a portrait mid-edit doesn't 409 the following save. */
      cardId: string;
    }
  | { ok: true; kind: "persona"; avatarUrl: string }
  | { ok: false; code: "not_found" | "bytes_missing" | "conflict"; message: string };

/**
 * §10.3 CROSSOVER RULE — copy the image's bytes INTO the avatar store rather
 * than pointing the avatar at the image. The two stores keep independent
 * guarantees: deleting the generated image (and purging its R2 object) must
 * never break a card version's avatar, which is referenced by version history
 * and by other users' pinned chats. This asymmetry is intentional.
 *
 * For a character that means a NEW immutable card snapshot (the avatar is part
 * of the card's content hash), so applying an avatar appends a version — the
 * same as any other edit. Existing chats stay pinned to their own snapshot.
 */
export async function applyImageAsAvatar(
  userId: string,
  imageRef: string,
  target: AvatarTarget,
): Promise<ApplyAvatarResult> {
  const image = await findUserImage(userId, imageRef);
  if (!image) return { ok: false, code: "not_found", message: "Image not found." };

  // The bytes are ours: generated by this pipeline, content-addressed, and
  // already screened (§10.1), so they skip the upload path's format validation.
  // ponytail: no re-validation of our own screened bytes; add readValidatedImage
  // here if an external source ever writes generated_image rows.
  const bytes = await getBlob(image.hash);
  if (!bytes) {
    return {
      ok: false,
      code: "bytes_missing",
      message: "This image's file is no longer available.",
    };
  }

  if (target.kind === "persona") {
    const persona = await getPersona(userId, target.personaRef);
    if (!persona) return { ok: false, code: "not_found", message: "Persona not found." };
    const updated = await saveAvatar(userId, target.personaRef, bytes);
    return { ok: true, kind: "persona", avatarUrl: updated.avatarPath ?? "" };
  }

  const character = await getCharacterById(userId, target.characterLineageId);
  if (!character) return { ok: false, code: "not_found", message: "Character not found." };
  // Already the current avatar (the §10.3 copy makes the card's avatarHash the
  // generation's hash) → idempotent no-op: no re-save, no CAS window to lose.
  if (character.avatarHash === image.hash) {
    // Still (re)record the canonical reference: a pre-visual row, or a pick of
    // the image whose bytes already ARE the avatar, must end up pointing at it.
    await setMemberReferenceImage(userId, target.characterLineageId, image.id);
    return {
      ok: true,
      kind: "character",
      avatarUrl: character.avatarPath,
      version: null,
      changed: false,
      cardId: character.cardId,
    };
  }
  // Re-save the CURRENT card content with the new avatar. `character.cardId` is
  // the snapshot we just read, so it is also the correct CAS base — a racing edit
  // in another tab loses here rather than clobbering.
  // The copy is stored under the IMAGE's hash, never sha256(bytes): an object
  // re-encoded in place keeps its original key, and the publish gate
  // (`avatarIsGenerated`) asks whether the card's avatar_hash is one of this
  // user's generated hashes — so the key must be the generation's, not a
  // recomputation that would silently differ for a converted master.
  const saved = await updateCharacterCard(
    userId,
    target.characterLineageId,
    characterToCardInput(character),
    bytes,
    character.cardId,
    image.hash,
  );
  // The picked image is now the character's canonical reference: studio turns
  // img2img from it by default (studio/turns.ts). No-op without a cast member.
  await setMemberReferenceImage(userId, target.characterLineageId, image.id);
  return {
    ok: true,
    kind: "character",
    // Content-addressing is the cache-bust: new avatar ⇒ new cardId ⇒ new URL,
    // so the hour-long cache never shows the old portrait.
    avatarUrl: characterAvatarUrl(saved.cardId),
    version: saved.version,
    changed: saved.changed,
    cardId: saved.cardId,
  };
}

