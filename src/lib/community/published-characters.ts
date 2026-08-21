// Character publishing (community slice 5a — architecture §3.1). The one write
// path that puts a character on the public catalog, shared by BOTH publish
// entry points: the user-facing flow (`POST /api/community/characters/[id]/publish`)
// and the admin's curation action (`POST /api/admin/community/characters`). They differ
// in exactly one gate — see `avatarGate` below — and in nothing else, so a
// screen or a version row can never be skipped by taking the other door.
//
// Unlike personas, publishing a version COPIES NOTHING: the bytes are the
// immutable `character_card` row, so a version is a pinned `card_id`
// (published-catalog.ts owns the tables and the append). Rows are never deleted
// — deletion tombstones, so `/c/[id]` keeps rendering a stub and every chat,
// fork and story pinned to an old version keeps working.
//
// Gate order (cheap → expensive):
//   1. ownership       — lineage scoped by userId (foreign/absent = same miss)
//   2. republish state — a tombstoned publication 409s forever; identical bytes
//                        are a no-op, not a phantom new version
//   3. already public  — this exact card is live under someone else's
//                        publication → remix it (5b), don't clone-publish it.
//                        SKIPPED when it is this remix's own source: the H2 gate
//                        below is that state's refusal, and it can be resolved
//   4. §10.2 avatar    — the provenance gate: the card's avatar must hash-match
//                        an owned, non-refused generated image — OR be the one
//                        this remix inherited from its pinned source version
//   5. H2 distinctness — a REMIX may not publish with the original's name AND
//                        avatar (slice 5b). Beside the avatar gate, so both
//                        doors inherit it and both refusals cost no LLM call
//   6. §10.1 screen    — MULTIMODAL: the card text AND the avatar bytes in one
//                        call, fail-closed
//   7. versioned upsert

import { revalidateTag } from "next/cache";
import { sql } from "drizzle-orm";
import { db, characterLineage } from "@/db/index";
import {
  PublicationRemovedError,
  cardPublishedElsewhere,
  getPublishedCharacterRow,
  listCharacterVersions,
  livePublishedByLineage,
  publishedCharacterForCard,
  publishedStateForLineage,
  setAllowImageGeneration,
  tombstonePublishedCharacter,
  upsertPublished,
} from "@/lib/characters/published-catalog";
import { getCharacterById, type Character } from "@/lib/characters/characters";
import { getAvatar, getCard, getLineage } from "@/lib/characters/character-store";
import { unbornSheetRefs } from "@/lib/characters/creator-store";
import { PUBLIC_LIBRARY_TAG } from "@/lib/characters/public-library-tag";
import { isUniqueViolation } from "@/lib/db/errors";
import { ownsGeneratedHash } from "@/lib/images/provenance";
import { screenPublishText } from "@/lib/community/publish-screen";
import {
  remixDistinctness,
  remixSourceForLineage,
  type DistinctnessHit,
} from "@/lib/community/remix";
import { notify, notifyMany } from "@/lib/community/notifications";
import { tombstoneImagesForCharacter } from "@/lib/community/published-images";
import { attributionUsers } from "@/lib/community/profiles";
import { targetOwner } from "@/lib/community/targets";
import { newPublicId } from "@/lib/short-id";
import { characterUrl, startChatUrl } from "@/lib/community/urls";
import type { RemovalKind } from "@/lib/community/types";

export type PublishCharacterCode =
  | "not_found"
  | "removed"
  | "already_public"
  | "avatar_not_generated"
  | "remix_not_distinct"
  | "screen_refused"
  | "screen_unavailable";

export type PublishCharacterResult =
  | {
      ok: true;
      publicId: string;
      seq: number;
      name: string;
      url: string;
      /**
       * FALSE only when this call did NOTHING: the card was already the live
       * published snapshot. Restoring an archived publication counts as a
       * change even though it appends no version — the page went from gone to
       * live, which is the whole point of the call.
       *
       * A no-op is a success, not an error: the post-condition the caller asked
       * for holds. The two doors then differ, deliberately — the admin's
       * "Update on Discover" is an idempotent sync and reports success, while
       * the user's "Publish update…" turns it into an actionable 409, since they
       * were promised "this becomes version N" and deserve to hear that nothing
       * changed rather than watch the modal close on a no-op.
       */
      changed: boolean;
    }
  | {
      ok: false;
      code: PublishCharacterCode;
      message: string;
      /** Present ONLY on `remix_not_distinct` (H2): what the remix has to be told
       *  apart from, and the one-tap rename to offer. A refusal the UI can
       *  RESOLVE, so it ships the material to resolve it with. */
      distinctness?: DistinctnessHit;
    };

export interface PublishCharacterOptions {
  /**
   * Run the §10.2 provenance gate (public imagery must be platform-generated).
   *
   * TRUE for the user-facing flow — §10.2 is explicit that an imported character
   * MUST get a generated avatar before publishing, and unlike a persona there is
   * no "publish avatar-less" escape: a character page without a portrait is not
   * a product, it's a broken one.
   *
   * FALSE for the admin curation action, which is the same grandfathering the
   * pre-5a catalog got: those avatars are human-reviewed AT curation time, which
   * is what the gate exists to approximate. The screen (step 5) still runs —
   * §10.1 admits no exceptions — so the only thing an admin skips is "were these
   * bytes generated here", never "is this content allowed".
   */
  avatarGate: boolean;
  /**
   * Studio slice 4: the creator's "anyone may generate images of this
   * character" opt-in. STICKY — `undefined` means "keep the current value", so
   * the admin door (which passes nothing) never resets a creator's choice.
   * Flag-only flips on an unchanged publication are handled by the same-bytes
   * short-circuit: catalog metadata, so no version row and no §10.1 re-screen.
   */
  allowImageGeneration?: boolean;
}

/** Everything about the card that becomes public, as one screenable document.
 *  Server-assembled from the card the user is publishing; the screen treats it
 *  as untrusted content (fenced by the task template). */
function screenableCardText(character: Character): string {
  const parts: Array<[string, string | undefined]> = [
    ["Name", character.name],
    ["Tagline", character.shortDescription],
    ["Description", character.description],
    ["Personality", character.personality],
    ["Scenario", character.scenario],
    ["Opening message", character.firstMessage],
    ["Alternate greetings", character.alternateGreetings.join("\n\n") || undefined],
    ["Example dialogue", character.messageExample],
    ["Creator notes", character.creatorNotes],
    ["Tags", character.tags.join(", ") || undefined],
  ];
  return parts
    .filter((p): p is [string, string] => Boolean(p[1]))
    .map(([label, value]) => `${label}: ${value}`)
    .join("\n\n");
}

export async function publishCharacter(
  userId: string,
  lineageId: string,
  opts: PublishCharacterOptions,
): Promise<PublishCharacterResult> {
  // 1. Ownership. getCharacterById is userId-scoped, so a foreign or unknown lineage
  // is the SAME miss — no probing another account's library for existence.
  const character = await getCharacterById(userId, lineageId);
  if (!character) return { ok: false, code: "not_found", message: "Character not found." };
  const cardId = character.cardId;

  // 1b. Birth gate: an UNBORN character (a draft cast member is still writing
  // into this lineage) is invisible product-wide — publishing a half-written
  // card is never intended, and nothing in the UI offers it. Same miss shape
  // as not_found: unborn IS "no such character" to the product.
  if (await unbornSheetRefs(userId, lineageId)) {
    return { ok: false, code: "not_found", message: "Character not found." };
  }

  // 2. Republish state. Read before the expensive gates so the two cheap answers
  // — "that publication is gone forever" and "nothing changed" — cost nothing.
  const state = await publishedStateForLineage(userId, lineageId);
  if (state?.removed) {
    return {
      ok: false,
      code: "removed",
      message: "This character's public page was removed and can't be republished.",
    };
  }
  // `!state.archived` is load-bearing: republishing an ARCHIVED publication at
  // the same card is how an admin RESTORES it, so short-circuiting on the card
  // alone would make "publish again" a silent no-op that never un-archives.
  if (state && state.cardId === cardId && !state.archived) {
    // Already public at exactly these bytes. Short-circuit BEFORE the screen:
    // re-screening content that is already public buys nothing and costs a
    // vision call every time an idempotent sync runs.
    // A requested FLAG FLIP is the one thing that still writes here (slice 4):
    // it's catalog metadata on unchanged content, so it flips in place — no
    // version row, no re-screen — and reports `changed: true` so the route
    // doesn't turn a real flip into a 409 `no_changes`.
    const flip =
      opts.allowImageGeneration !== undefined &&
      opts.allowImageGeneration !== state.allowImageGeneration;
    if (flip) {
      await setAllowImageGeneration(userId, lineageId, opts.allowImageGeneration === true);
    }
    return {
      ok: true,
      publicId: state.publicId,
      seq: state.currentSeq,
      name: character.name,
      url: characterUrl(state.publicId, character.name),
      changed: flip,
    };
  }

  // Remix provenance, resolved ONCE: the next three gates all need it (the
  // already-public refusal, §10.2 avatar inheritance, and the H2 comparison).
  // Null for a character that isn't a remix.
  const remixSource = await remixSourceForLineage(userId, lineageId);

  // 3. An unmodified copy of someone else's public character (owner call
  // 2026-07-27). Content-addressing makes this exact: identical bytes ⇒
  // identical card_id. The product answer is a remix (slice 5b), which keeps the
  // provenance chain and has to pass the H2 distinctness gate.
  const elsewhere = await cardPublishedElsewhere(cardId, userId, lineageId);
  // …and a user who already TOOK that path skips this refusal, because they are
  // standing in it: an unedited remix has its source's exact bytes, so this
  // fires first and tells them to "edit it and remix" — which is what they did.
  // The H2 gate below is the honest refusal for that state, and it can be
  // resolved inline. Scoped to their OWN source, so an identical copy of some
  // THIRD character is still refused here.
  const isOwnSource = remixSource !== null && elsewhere?.publicId === remixSource.sourcePublicId;
  if (elsewhere && !isOwnSource) {
    return {
      ok: false,
      code: "already_public",
      message:
        "This character is already public, unchanged, from someone else. Edit it to make it your own version before publishing.",
    };
  }

  // 4. §10.2 provenance gate — before the screen, so a gate miss costs no LLM
  // call. The avatar bytes are also what the multimodal screen classifies, so
  // this read serves both steps. The hash lives on the CARD record (the
  // Character view carries a serving path, not the content hash).
  const avatarHash = (await getCard(cardId))?.avatarHash ?? null;
  let avatarBytes: Buffer | null = null;
  if (avatarHash) avatarBytes = await getAvatar(avatarHash);
  if (opts.avatarGate) {
    if (!avatarHash || !avatarBytes) {
      return {
        ok: false,
        code: "avatar_not_generated",
        message: "Give this character a generated avatar before publishing it.",
      };
    }
    // A REMIX inherits its pinned source version's portrait (slice 5b — an
    // additive reading of §10.2, recorded in architecture §3.1). Those bytes are
    // in the platform-generated set and were screened when the ORIGINAL
    // published them; the `character_remix` row is the entitlement. Without this
    // the remixer would be told their avatar "wasn't generated on Char" —
    // untrue, and it would make the H2 duplication case (same name AND avatar)
    // unreachable for exactly the remixes it was designed for.
    // Owner-scoping still applies to every other avatar: that check, not set
    // membership, is what stops someone re-uploading a downloaded public image.
    const inherited = remixSource !== null && remixSource.avatarHash === avatarHash;
    if (!inherited && !(await ownsGeneratedHash(userId, avatarHash))) {
      return {
        ok: false,
        code: "avatar_not_generated",
        message:
          "Public avatars must be generated on Char — uploaded or imported images can't be published. Generate one for this character first.",
      };
    }
  }

  // 5. H2 distinctness (slice 5b). Only a REMIX can trip this — it is driven by
  // the `character_remix` stamp, never by two unrelated characters that happen
  // to share a name. Before the screen for the avatar gate's reason (a refusal
  // must cost no vision call), and the refusal carries what the modal needs to
  // resolve it in place rather than dead-ending the user.
  const publisher = (await attributionUsers([userId])).get(userId)?.name ?? "";
  const notDistinct = remixDistinctness(
    remixSource,
    { name: character.name, avatarHash },
    publisher,
  );
  if (notDistinct) {
    return {
      ok: false,
      code: "remix_not_distinct",
      message: `A remix has to be tellable apart from ${notDistinct.original.name} — change its name or its avatar.`,
      distinctness: notDistinct,
    };
  }

  // 6. §10.1 screen. MULTIMODAL for characters: the card text and the avatar that
  // goes public with it are one publication, so they are judged in one call —
  // text that is fine beside one image is not automatically fine beside another.
  // Fail-closed: an unavailable screen blocks the publish.
  let screen;
  try {
    screen = await screenPublishText({
      kind: "character",
      userId,
      content: screenableCardText(character),
      image: avatarBytes ? { bytes: avatarBytes, mediaType: "image/png" } : undefined,
    });
  } catch {
    return {
      ok: false,
      code: "screen_unavailable",
      message: "Publishing is temporarily unavailable — please try again shortly.",
    };
  }
  if (screen.verdict === "refuse") {
    return {
      ok: false,
      code: "screen_refused",
      message: screen.reason ?? "This character can't be published under the content rules.",
    };
  }

  // 6. Append the version (mints the public id on a first publish). The retry
  // absorbs the one losable race — a §7.1 public-id PK collision, arbitrated by
  // the database and answered with a fresh id.
  let result;
  for (let attempt = 0; ; attempt++) {
    try {
      result = await upsertPublished({
        sourceUserId: userId,
        sourceLineageId: lineageId,
        cardId,
        // Capture the publisher's current tags so the catalog shows what they
        // see (card tags or a lineage override); editCharacterTags syncs later.
        tagsOverride: character.tags,
        screenVerdict: screen.verdict,
        allowImageGeneration: opts.allowImageGeneration,
        // New publications get the §7.1 humane id (~12 unambiguous chars). The
        // pre-5a catalog's UUIDs stay valid — `/c/[id]` resolves by id, never by
        // shape — so nothing has to be rewritten.
        publicId: newPublicId(),
      });
      break;
    } catch (err) {
      if (err instanceof PublicationRemovedError) {
        return { ok: false, code: "removed", message: err.message };
      }
      if (isUniqueViolation(err) && attempt < 2) continue;
      throw err;
    }
  }
  // Discover reads the catalog through a cached tag (owner call 2026-07-27:
  // user publishes are visible on Discover immediately), so a publish that
  // didn't bust it would look like it silently failed.
  revalidateTag(PUBLIC_LIBRARY_TAG, "max");
  await notifyPublish(userId, result.publicId, result.seq, cardId, remixSource, state?.currentSeq ?? 0);
  return {
    ok: true,
    publicId: result.publicId,
    seq: result.seq,
    name: character.name,
    url: characterUrl(result.publicId, character.name),
    // Anything that reached upsertPublished changed something: a new version, or
    // an un-archive. The only no-op is the short-circuit above.
    changed: true,
  };
}

/**
 * The two notifications a successful publish owes (slice 6b — 5b/5c shipped the
 * actions and deliberately wrote no rows):
 *
 *  • `remix_published` — the ORIGINAL's creator hears that a remix of theirs
 *    went public. Only on the remix's FIRST publish: every later version of it
 *    is the remixer's own work, not news about the original.
 *  • `character_updated` — §10.4's fan-out. Every HOLDER of an older published
 *    version (the same predicate `upstreamCharacterUpdate` uses per chat: their
 *    lineage still sits on a published version's card, i.e. an unedited clone)
 *    gets one row. Nobody's chat is touched — the offer stays computed; this
 *    only makes it discoverable from the inbox.
 *
 * Never throws: a publish that succeeded must not report failure because its
 * notification didn't (`notify`/`notifyMany` swallow their own errors).
 */
async function notifyPublish(
  userId: string,
  publicId: string,
  seq: number,
  cardId: string,
  remixSource: { sourcePublicId: string } | null,
  previousSeq: number,
): Promise<void> {
  if (remixSource && seq === 1) {
    const original = await targetOwner("character", remixSource.sourcePublicId);
    if (original) {
      await notify({
        userId: original,
        kind: "remix_published",
        targetKind: "character",
        // Points at the REMIX — the page they'd want to look at.
        targetId: publicId,
        actorUserId: userId,
      });
    }
  }

  // A first publish has no holders by definition (nobody could have cloned a
  // character that wasn't public yet), and an UN-ARCHIVE appended no version —
  // "a new version" would be a lie to everyone holding the current one.
  if (seq <= 1 || seq === previousSeq) return;
  const olderCards = (await listCharacterVersions(publicId))
    .map((v) => v.cardId)
    .filter((id) => id !== cardId);
  if (olderCards.length === 0) return;
  const holders = await db
    .selectDistinct({ userId: characterLineage.userId })
    .from(characterLineage)
    // ONE array param via sql.param — a bare `${arr}` renders n placeholders and
    // compiles to invalid SQL inside ANY() (fragility rule 15).
    .where(sql`${characterLineage.currentCardId} = ANY(${sql.param(olderCards)}::text[])`);
  await notifyMany(
    holders.map((h) => h.userId),
    { kind: "character_updated", targetKind: "character", targetId: publicId, actorUserId: userId },
  );
}

export interface UpstreamCharacterUpdate {
  publicId: string;
  characterName: string;
  /** The version the holder's copy sits on (null if it isn't a published one). */
  yourSeq: number | null;
  /** The version the creator has published since. */
  latestSeq: number;
  /** Where "chat with the new version" goes — a NEW chat on the latest card. */
  startUrl: string;
}

/**
 * §10.4, the OFFER half: "the creator published a newer version". Computed, per
 * chat, from the card the chat's character copy is pinned to versus the catalog's
 * current one — there is no column and no fan-out, so a publish costs nothing and
 * **cannot touch anyone's chat**. That is the whole invariant: chats stay pinned,
 * the offer is the only thing that appears (the `character_updated` notification
 * row is retro-wired in slice 6 with the rest).
 *
 * Returns null unless ALL of these hold:
 *  • the caller isn't the publisher — their own edits are the existing "use
 *    latest" banner, which is a different sentence and a different action;
 *  • their copy is an UNEDITED clone of a published version (that is exactly what
 *    `publishedCharacterForCard` answers) — once they have edited it, the copy is
 *    their own character and an upstream diff is not an update to offer;
 *  • the catalog has moved past that version.
 *
 * Taking the offer (owner call 2026-07-28) starts a NEW chat on the new version
 * via the existing `/start/[id]` clone-or-reuse path. The existing chat and the
 * existing library copy are never written to — nothing to reconcile, nothing to
 * lose, and "old versions stay chattable" stays literally true.
 */
export async function upstreamCharacterUpdate(
  userId: string,
  lineageId: string,
  pinnedCardId: string,
): Promise<UpstreamCharacterUpdate | null> {
  const lineage = await getLineage(userId, lineageId);
  if (!lineage) return null;
  // Their own publication → not an upstream update.
  if ((await livePublishedByLineage(userId)).has(lineageId)) return null;

  const source = await publishedCharacterForCard(lineage.currentCardId);
  if (!source) return null;
  const row = await getPublishedCharacterRow(source.publicId);
  if (!row || row.removedKind !== null || row.archived) return null;
  // The chat composes against `pinnedCardId`; if the catalog is already on those
  // bytes there is nothing newer to offer, whichever card the lineage sits on.
  if (row.cardId === pinnedCardId) return null;

  const versions = await listCharacterVersions(source.publicId);
  const yours = versions.find((v) => v.cardId === pinnedCardId);
  // Name the version honestly or not at all: an unnamed "newer version" beats a
  // number we'd have to guess at.
  const card = await getCard(row.cardId);
  const name = typeof card?.card.name === "string" ? card.card.name : "this character";
  return {
    publicId: source.publicId,
    characterName: name,
    yourSeq: yours?.seq ?? null,
    latestSeq: row.currentSeq,
    startUrl: startChatUrl(source.publicId),
  };
}
