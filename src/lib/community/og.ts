/**
 * OG link-preview card DATA (community architecture §8, cross-cutting 6, slice 8;
 * retention wireframe §5a–5d). This module answers one question per public
 * surface — "what goes on the card?" — and the route
 * (`src/app/og/[kind]/[id]/route.tsx`) turns the answer into pixels.
 *
 * Two rules are load-bearing and live HERE, not at the five call sites:
 *
 *  1. **Explicit imagery never leaves the platform in a card** (decision 16).
 *     `explicit` is resolved from the STORED classification — `published_image`
 *     for an image, and for every avatar-fronted surface a sha256 lookup back
 *     into `generated_image` (§10.3 copies bytes, so the avatar's hash IS the
 *     generation's hash — `isExplicitGeneratedHash`). The caller cannot pass it
 *     in, so no page can accidentally opt out.
 *  2. **Removed/tombstoned/archived subjects have no card.** They resolve to
 *     null and the route 404s, so the page's own `noindex` stub (§8.1) is what
 *     unfurls — never a preview of content that was taken down.
 *
 * Art is inlined as a data URI rather than an absolute URL. Satori would
 * otherwise have to fetch our own routes over HTTP to render, which turns one
 * scraper request into two and needs an origin this module has no business
 * knowing.
 */

import { createHash } from "node:crypto";
import { resolveAppUrl } from "@/lib/billing/app-url";
import { getCard } from "@/lib/characters/character-store";
import { publicCardToCharacter } from "@/lib/characters/characters";
import { getPublishedCharacterRow } from "@/lib/characters/published-catalog";
import { listPublishedCharactersForUser } from "@/lib/characters/published-cards";
import { fetchPublicAvatar, listPublicCharacters } from "@/lib/characters/public-library";
import { getBlob } from "@/lib/images/blobs";
import { imageMimeOf } from "@/lib/images/mime";
import sharp from "@/lib/images/sharp";
import { isExplicitGeneratedHash } from "@/lib/images/provenance";
import { attributionUsers, getPublicProfile } from "@/lib/community/profiles";
import {
  getPublishedChat,
  listPublishedChats,
  listPublishedChatsForUser,
} from "@/lib/community/published-chats";
import { getPublishedImage } from "@/lib/community/published-images";
import { galleryEnabled, listGallery, listGalleryForCharacters } from "@/lib/community/gallery";
import { hasTagKey, tagLabel } from "@/lib/community/tags";
import { lovedTotal, tagKey, type GallerySort, type StoryIndexSort } from "@/lib/community/types";
import { parseGallerySort, parseStoryIndexSort } from "@/lib/community/validators";
import {
  getPublishedPersona,
  getVersionContent,
  readPublishedPersonaAvatar,
} from "@/lib/community/published-personas";
import { readReactions } from "@/lib/community/reactions";
import { assertNever, compactCount } from "@/lib/utils";
import { ogImageUrl, type OgKind } from "@/lib/community/urls";

/** Absolute URL for a site-relative path — OG `images` and the sitemap both need
 *  one, and `resolveAppUrl()` is the single source (never `window`: this is
 *  server-only, which is also why it does not live in the client-safe
 *  `urls.ts`). */
export function absoluteUrl(path: string): string {
  return `${resolveAppUrl()}${path}`;
}

/**
 * The `openGraph`/`twitter` half of a public page's metadata. One helper rather
 * than four hand-written copies: og and twitter must name the SAME card, and a
 * page that set only one of them would unfurl the site-default card on half the
 * platforms. Absolute by requirement — the OG spec has no relative `og:image`.
 */
export function ogMetadata(kind: OgKind, id: string) {
  const url = absoluteUrl(ogImageUrl(kind, id));
  return {
    openGraph: { images: [{ url, width: 1200, height: 630 }] },
    twitter: { card: "summary_large_image" as const, images: [url] },
  };
}

/** What the card template renders. One shape for all five kinds — the layout
 *  differs only in `round` (a profile avatar is a circle) and in whether the art
 *  is the subject (an image) or a portrait beside text. */
export interface OgCard {
  /** Small caps line above the title ("CHAR", "CHAR · STORY"). */
  eyebrow: string;
  title: string;
  /** The attribution line under the title ("strict · teacher · by @mira"). */
  subtitle: string;
  /** One headline stat ("44k chats"), or "" for none — never a fake zero. */
  stat: string;
  /** PNG/JPEG data URI, or null → the wordmark-only fallback card. */
  art: string | null;
  /** Circle-crop the art (profiles) instead of the rounded rectangle. */
  round: boolean;
  /** The art IS the card (images) — full-bleed left panel rather than a portrait. */
  full: boolean;
  /** decision 16: render the blurred variant, no legible detail, 18+ overlay. */
  explicit: boolean;
}

const MAX_TITLE = 60;
const MAX_SUBTITLE = 80;
/** Mirrors `/t/[tag]`'s own IMAGE_CAP so the card's count matches the page's. */
const TAG_IMAGE_CAP = 60;
/** How many characters a browse card will try before accepting a flagged lead
 *  portrait. Bounded because each probe is an avatar read + a hash lookup. */
const LEAD_PROBE = 4;

function clamp(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** "44k chats" — the wireframe's compact stat. Zero renders as no stat at all
 *  (§03's rule: a new page must read intentional, not broken). The arithmetic is
 *  `compactCount`, shared with the two admin formatters (utils.ts). */
function stat(n: number, singular: string, plural = `${singular}s`): string {
  if (n <= 0) return "";
  return `${compactCount(n)} ${n === 1 ? singular : plural}`;
}

function handleOf(users: Map<string, { handle: string | null; banned: boolean }>, id: string | null) {
  if (!id) return null;
  const u = users.get(id);
  // A banned author flattens exactly as AttributionChip flattens it (§5).
  return u && !u.banned && u.handle ? `@${u.handle}` : null;
}

/** Bytes → data URI for Satori. `@vercel/og` rasterizes with resvg-wasm 2.4
 *  (resvg 0.29), which decodes PNG/JPEG/GIF but NOT WebP — and the master is
 *  WebP since 2026-10-27 — so a WebP (or anything else) is transcoded to a
 *  ≤1200 px PNG here, at render time; PNG/JPEG bytes (persona bytea avatars
 *  may still be PNG) ride through as they are. The card is 1200 wide, so the
 *  cap loses nothing and keeps the SVG Satori builds small. */
const OG_ART_MAX_EDGE = 1200;
async function dataUri(bytes: Uint8Array): Promise<string> {
  const mime = imageMimeOf(bytes);
  if (mime === "image/png" || mime === "image/jpeg") {
    return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
  }
  const png = await sharp(bytes).resize({ width: OG_ART_MAX_EDGE, height: OG_ART_MAX_EDGE, fit: "inside", withoutEnlargement: true }).png().toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}

/** Stored bytes + the key they live under. The key is the provenance hash the
 *  §10.3 lookup needs; it is NEVER recomputed from the bytes here — an object
 *  re-encoded in place keeps its original key, so sha256(bytes) would silently
 *  miss and render explicit art un-blurred. */
type Art = { bytes: Uint8Array; hash: string };

/** Art → data URI + the §10.3 explicit lookup, in one step so no caller can
 *  render art without asking the classification question. */
async function artFrom(art: Art | null): Promise<{ art: string | null; explicit: boolean }> {
  if (!art || art.bytes.length === 0) return { art: null, explicit: false };
  const explicit = await isExplicitGeneratedHash(art.hash);
  return { art: await dataUri(art.bytes), explicit };
}

/** A live catalog row's card as a display Character (the same read `/c/[id]`
 *  does), or null when the card is missing or unparseable. */
async function displayCharacter(row: {
  publicId: string;
  cardId: string;
  tagsOverride: string[] | null;
  publishedAt: number;
}) {
  const record = await getCard(row.cardId);
  if (!record) return null;
  return publicCardToCharacter(record, {
    publicId: row.publicId,
    tagsOverride: row.tagsOverride,
    publishedAt: row.publishedAt,
  });
}

/** The character's current published avatar — the MASTER (no size) plus the
 *  card's `avatar_hash`, which is the provenance key (image-derivatives-webp
 *  §4.1); `fetchPublicAvatar` is also the "is this card published" gate. */
async function characterArt(cardId: string): Promise<Art | null> {
  const avatar = await fetchPublicAvatar(cardId);
  if (!avatar) return null;
  const hash = (await getCard(cardId))?.avatarHash;
  if (!hash) return null;
  return { bytes: new Uint8Array(await new Response(avatar.stream).arrayBuffer()), hash };
}

async function characterCard(publicId: string): Promise<OgCard | null> {
  const row = await getPublishedCharacterRow(publicId);
  if (!row || row.archived || row.removedKind !== null) return null;
  const character = await displayCharacter(row);
  if (!character) return null;
  const users = await attributionUsers([row.sourceUserId]);
  const by = handleOf(users, row.sourceUserId);
  const tags = character.tags.slice(0, 2).join(" · ");
  const { art, explicit } = await artFrom(await characterArt(row.cardId));
  return {
    eyebrow: "CHAR",
    title: clamp(character.name, MAX_TITLE),
    subtitle: clamp([tags, by ? `by ${by}` : ""].filter(Boolean).join(" · "), MAX_SUBTITLE),
    stat: stat(row.chatStartedCount, "chat"),
    art,
    round: false,
    full: false,
    explicit,
  };
}

async function chatCard(publicId: string): Promise<OgCard | null> {
  const chat = await getPublishedChat(publicId);
  if (!chat || chat.removedKind !== null) return null;
  // An anonymous publication is anonymous in its link preview too — the same
  // query-level rule the page and the shelves apply (§4a).
  const users = chat.anonymous
    ? new Map<string, { handle: string | null; banned: boolean }>()
    : await attributionUsers([chat.publisherUserId ?? ""]);
  const by = chat.anonymous ? null : handleOf(users, chat.publisherUserId);
  const { art, explicit } = await artFrom(await characterArt(chat.characterCardId));
  return {
    eyebrow: "CHAR · STORY",
    title: clamp(`“${chat.title}”`, MAX_TITLE),
    subtitle: clamp(
      [`with ${chat.characterName}`, by ? `shared by ${by}` : ""].filter(Boolean).join(" · "),
      MAX_SUBTITLE,
    ),
    stat: stat(chat.viewCount, "read"),
    art,
    round: false,
    full: false,
    explicit,
  };
}

async function personaCard(publicId: string): Promise<OgCard | null> {
  const persona = await getPublishedPersona(publicId);
  if (!persona || persona.removedKind !== null) return null;
  const current = await getVersionContent(persona.publicId, persona.currentSeq);
  if (!current) return null;
  const users = await attributionUsers([persona.sourceUserId ?? ""]);
  const by = handleOf(users, persona.sourceUserId);
  const bytes = current.hasAvatar
    ? await readPublishedPersonaAvatar(persona.publicId, persona.currentSeq)
    : null;
  // A persona avatar is a bytea COPY with no stored source hash: the §10.3
  // lookup can only hash the copy. That matches a generation's key exactly
  // when the copy IS the delivered master (every image generated since
  // 2026-10-27, and pre-conversion PNG copies of PNG masters); a converted
  // master picked as a persona avatar later misses here. Known gap — the fix
  // is a source-hash column on the persona row, not a re-hash elsewhere.
  const { art, explicit } = await artFrom(
    bytes ? { bytes: new Uint8Array(bytes), hash: createHash("sha256").update(bytes).digest("hex") } : null,
  );
  return {
    eyebrow: "CHAR · PERSONA",
    title: clamp(current.name, MAX_TITLE),
    subtitle: clamp([current.description, by ? `by ${by}` : ""].filter(Boolean).join(" · "), MAX_SUBTITLE),
    stat: "",
    art,
    round: false,
    full: false,
    explicit,
  };
}

async function profileCard(handle: string): Promise<OgCard | null> {
  const profile = await getPublicProfile(handle.toLowerCase());
  if (!profile) return null;
  const [characters, chats] = await Promise.all([
    listPublishedCharactersForUser(profile.id),
    listPublishedChatsForUser(profile.id),
  ]);
  const bytes = profile.avatarHash ? await getBlob(profile.avatarHash) : null;
  const { art, explicit } = await artFrom(bytes && profile.avatarHash ? { bytes, hash: profile.avatarHash } : null);
  return {
    eyebrow: "CHAR",
    title: `@${profile.handle}`,
    subtitle: clamp(profile.name, MAX_SUBTITLE),
    stat: [stat(characters.length, "character"), stat(chats.length, "story")]
      .filter(Boolean)
      .join(" · "),
    art,
    round: true,
    full: false,
    explicit,
  };
}

async function imageCard(publicId: string): Promise<OgCard | null> {
  const image = await getPublishedImage(publicId);
  if (!image || image.removedKind !== null) return null;
  const [users, reactions, characterRow] = await Promise.all([
    attributionUsers([image.publisherUserId]),
    readReactions({ kind: "image", id: image.publicId }, null),
    getPublishedCharacterRow(image.characterPublicId),
  ]);
  const by = handleOf(users, image.publisherUserId);
  const character =
    characterRow && !characterRow.archived ? await displayCharacter(characterRow) : null;
  const name = character?.name ?? "";
  const hearts = lovedTotal(reactions.counts);
  const bytes = await getBlob(image.hash);
  return {
    eyebrow: "CHAR",
    title: clamp(name || "Image", MAX_TITLE),
    subtitle: clamp(by ? `image by ${by}` : "image", MAX_SUBTITLE),
    stat: stat(hearts, "reaction"),
    art: bytes ? await dataUri(bytes) : null,
    round: false,
    full: true,
    // The image's OWN classification — the one surface where it is a stored
    // column and no hash lookup is needed (§3.3).
    explicit: image.explicit,
  };
}

/** A lead character's portrait + its §10.3 explicit answer, for the two BROWSE
 *  cards (which have no subject of their own and borrow one). */
async function leadCharacterArt(publicId: string) {
  const row = await getPublishedCharacterRow(publicId);
  if (!row || row.archived || row.removedKind !== null) return { art: null, explicit: false };
  return artFrom(await characterArt(row.cardId));
}

/**
 * The global gallery (`/i`). `id` is the SORT, so the card can name the
 * shelf it links to. Two things make it return null instead of a card: the
 * `CHAR_GALLERY` launch flag being off (the page 404s, so its card must too —
 * the same rule the sitemap follows) and an empty feed.
 */
/** One subtitle per sort — exhaustive, so a new GallerySort member is a compile
 *  error here instead of a card that silently claims "newest". */
const GALLERY_SUBTITLES: Record<GallerySort, string> = {
  trending: "Trending images this week",
  new: "The newest images",
  top: "The most-loved images",
  viewed: "The most-viewed images",
  chatted: "Images of the most-chatted characters",
  commented: "The most-commented images",
};

async function galleryCard(sort: string): Promise<OgCard | null> {
  if (!galleryEnabled()) return null;
  const parsed = parseGallerySort(sort);
  const tiles = await listGallery(parsed);
  // Prefer a SAFE lead so the browse card isn't gratuitously blurred; if every
  // live image is flagged, the blur is the honest answer.
  const lead = tiles.find((t) => !t.explicit) ?? tiles[0];
  if (!lead) return null;
  const image = await getPublishedImage(lead.publicId);
  const bytes = image ? await getBlob(image.hash) : null;
  return {
    eyebrow: "CHAR · GALLERY",
    title: "Gallery",
    subtitle: GALLERY_SUBTITLES[parsed],
    stat: stat(tiles.length, "image"),
    art: bytes ? await dataUri(bytes) : null,
    round: false,
    full: true,
    explicit: lead.explicit,
  };
}

/** One subtitle per sort — exhaustive, the `GALLERY_SUBTITLES` rule. */
const STORIES_SUBTITLES: Record<StoryIndexSort, string> = {
  trending: "The stories people are reading now",
  top: "The most-forked stories",
  viewed: "The most-read stories",
  new: "The newest stories",
  messages: "The longest stories",
};

/**
 * The stories index (`/s`). `id` is the SORT, the `galleryCard` convention —
 * but no launch flag: the page is always live. Lead art is a SAFE character
 * portrait probed exactly as `tagCard` does; an empty feed gets no card.
 */
async function storiesIndexCard(sort: string): Promise<OgCard | null> {
  const parsed = parseStoryIndexSort(sort);
  const rows = await listPublishedChats(parsed);
  if (rows.length === 0) return null;
  let art: string | null = null;
  let explicit = false;
  for (const row of rows.slice(0, LEAD_PROBE)) {
    const resolved = await leadCharacterArt(row.characterPublicId);
    art = resolved.art;
    explicit = resolved.explicit;
    if (resolved.art && !resolved.explicit) break;
  }
  return {
    eyebrow: "CHAR · STORIES",
    title: "Stories",
    subtitle: STORIES_SUBTITLES[parsed],
    stat: stat(rows.length, "story"),
    art,
    round: false,
    full: true,
    explicit,
  };
}

/**
 * A tag page (`/t/[tag]`). `id` is the normalized `tagKey()`, exactly as the
 * page resolves it — so one tag is one card as well as one URL (§7.1). A tag
 * that matches nothing has nothing to preview and gets no card.
 */
async function tagCard(rawKey: string): Promise<OgCard | null> {
  const key = tagKey(rawKey);
  if (!key) return null;
  const all = await listPublicCharacters();
  const matched = all.filter((c) => hasTagKey(c, key));
  if (matched.length === 0) return null;
  // The same capped read the page makes, so the card's numbers and the page's
  // numbers cannot disagree.
  const images = await listGalleryForCharacters(
    matched.map((c) => c.id),
    "top",
    TAG_IMAGE_CAP,
  );
  // Prefer a SAFE lead portrait, exactly as the gallery card does: a tag that
  // happens to contain one flagged character must not blur the whole tag's card
  // while a safe portrait is sitting right there. Bounded probe — a tag whose
  // first few characters are all flagged blurs, which is the honest answer.
  let art: string | null = null;
  let explicit = false;
  for (const candidate of matched.slice(0, LEAD_PROBE)) {
    const resolved = await leadCharacterArt(candidate.id);
    art = resolved.art;
    explicit = resolved.explicit;
    if (resolved.art && !resolved.explicit) break;
  }
  return {
    eyebrow: "CHAR · TAG",
    title: clamp(`#${tagLabel(key, matched)}`, MAX_TITLE),
    subtitle: "Characters and images on Char",
    stat: [stat(matched.length, "character"), stat(images.length, "image")]
      .filter(Boolean)
      .join(" · "),
    art,
    round: false,
    full: false,
    explicit,
  };
}

/** The one entry point. `null` = no card (unknown, tombstoned, archived) and the
 *  route answers 404, so the site-default card unfurls instead. */
export async function resolveOgCard(kind: OgKind, id: string): Promise<OgCard | null> {
  switch (kind) {
    case "c":
      return characterCard(id);
    case "s":
      return chatCard(id);
    case "p":
      return personaCard(id);
    case "u":
      return profileCard(id);
    case "i":
      return imageCard(id);
    case "g":
      return galleryCard(id);
    case "t":
      return tagCard(id);
    case "st":
      return storiesIndexCard(id);
    default:
      return assertNever(kind);
  }
}
