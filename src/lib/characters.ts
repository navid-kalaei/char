import { unstable_cache, revalidateTag } from "next/cache";
import { st } from "./st";
import type { CharacterCardInput } from "./character-card";
import { readArchivedIds, removeFromArchive } from "./character-archive";
import { deleteChatsForCharacter } from "./chats";

/**
 * The character card set on ST changes rarely (only create/delete), but every
 * page navigation calls listCharacters/getCharacter, so the underlying HTTP
 * round-trip to ST was being paid on each one. We memoise the *ST responses*
 * (not the archived-flag merge — that's a cheap local read kept fresh per call)
 * behind a tag and bust it from the create/delete mutations. st.ts still uses
 * cache:"no-store" on the inner fetch, so the only thing keeping data live is
 * this tag — the staleness bug st.ts warns about can't reappear.
 */
const CHARACTERS_TAG = "characters";

const fetchAllStCharacters = unstable_cache(
  async () => st.postJson<StCharacterEntry[]>("/api/characters/all", {}),
  ["st-characters-all"],
  { tags: [CHARACTERS_TAG] }
);

const fetchStCharacter = unstable_cache(
  async (avatarFile: string) =>
    st.postJson<StCharacterEntry>("/api/characters/get", { avatar_url: avatarFile }),
  ["st-character-get"],
  { tags: [CHARACTERS_TAG] }
);

export interface CardSummary {
  /** Clean prose preview with card syntax stripped. May be "". */
  blurb: string;
  /** A few personality keywords, for chips. May be empty. */
  traits: string[];
}

export interface Character {
  id: string;
  avatarFile: string;
  name: string;
  description: string;
  shortDescription: string;
  /** Card-ready preview: elegant prose + trait chips parsed from the raw card. */
  summary: CardSummary;
  personality?: string;
  scenario?: string;
  firstMessage?: string;
  /** Swipe-able alternative openers (card `alternate_greetings`). */
  alternateGreetings: string[];
  messageExample?: string;
  avatarPath: string;
  /** Hidden from the main library grid (loob-side only). See character-archive. */
  archived: boolean;
}

interface StCharacterEntry {
  name: string;
  avatar: string;
  description?: string;
  personality?: string;
  first_mes?: string;
  scenario?: string;
  mes_example?: string;
  data?: {
    description?: string;
    personality?: string;
    first_mes?: string;
    scenario?: string;
    mes_example?: string;
    alternate_greetings?: string[];
  };
}

function shorten(text: string, n = 180): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  if (!flat) return "";
  if (flat.length <= n) return flat;
  return flat.slice(0, n - 1).trimEnd() + "…";
}

function titleCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Strip bracket/quote noise and collapse whitespace into readable prose. */
function cleanProse(s: string): string {
  return s
    .replace(/[[\]]/g, " ")
    .replace(/["“”]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Clamp to n chars on a word boundary with a trailing ellipsis. */
function clampProse(s: string, n: number): string {
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > n * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd() + "…";
}

/** `"caring", "protective"` or `a, b; c` -> ["caring","protective",...]. */
function splitList(value: string): string[] {
  return value
    .split(/[,;]+/)
    .map((t) => t.replace(/^["'\s]+|["'\s]+$/g, "").trim())
    .filter(Boolean);
}

function sentenceFromTraits(traits: string[]): string {
  const lower = traits.map((t) => t.toLowerCase());
  if (lower.length === 1) return titleCase(lower[0]) + ".";
  const head = lower.slice(0, -1).join(", ");
  return titleCase(`${head}, and ${lower[lower.length - 1]}.`);
}

const HAS_SPACE = /\s/;

/**
 * Turn a raw SillyTavern card description into a card-ready summary. Cards come
 * in two messy shapes:
 *   "[Character: X; Personality: strict, formal; Description: <prose>]"   and
 *   "[Name's Personality= "caring", "kind"] [Name's body= "..."] <START>…"
 * We pull out a clean prose blurb (a narrative Description, or free prose) and
 * a handful of personality traits for chips — and drop brackets, key labels,
 * quotes, dialogue examples, and {{template}} turns.
 */
export function parseCardSummary(raw: string): CardSummary {
  const text = (raw ?? "").trim();
  if (!text) return { blurb: "", traits: [] };

  // Everything before example dialogue / the first chat turn is the description.
  const head = text
    .split(/<START>/i)[0]
    .split(/\{\{(?:user|char)\}\}\s*:/i)[0];

  // Flatten both shapes: brackets become separators, then split on ';' and
  // newlines into "Key: value" / "Key= value" chunks.
  const chunks = head
    .replace(/[[\]]/g, "\n")
    .split(/[;\n]+/)
    .map((c) => c.trim())
    .filter(Boolean);

  const fields = new Map<string, string>();
  const freeProse: string[] = [];
  for (const chunk of chunks) {
    const m = chunk.match(/^([A-Za-z][\w'’ -]{0,28}?)\s*[:=]\s*([\s\S]+)$/);
    if (m) {
      // Normalise "Seraphina's Personality" -> "personality".
      const key = m[1].trim().toLowerCase().replace(/^.*?['’]s\s+/, "");
      if (!fields.has(key)) fields.set(key, m[2].trim());
    } else if (chunk.length > 24 && HAS_SPACE.test(chunk)) {
      freeProse.push(chunk);
    }
  }

  const traits = splitList(fields.get("personality") ?? "")
    .map(titleCase)
    .filter((t, i, a) => a.indexOf(t) === i)
    .slice(0, 5);

  // Blurb: a narrative Description wins, then any free prose. (Trait-only cards
  // get an empty blurb and lean on the chips instead — see the card UI.)
  const description = fields.get("description") ?? "";
  let blurb = "";
  if (description.length > 40 && HAS_SPACE.test(description)) {
    blurb = description;
  } else if (freeProse.length) {
    blurb = freeProse.join(" ");
  }

  return { blurb: clampProse(cleanProse(blurb), 240), traits };
}

function idFromAvatar(avatar: string): string {
  return avatar.replace(/\.png$/i, "");
}

function toCharacter(entry: StCharacterEntry, archived = false): Character {
  const d = entry.data ?? {};
  const description = d.description ?? entry.description ?? "";
  const id = idFromAvatar(entry.avatar);
  const summary = parseCardSummary(description);
  // Plain-text fallback (used by the chat rail): prose blurb, else a trait
  // sentence, else the cleaned raw description.
  const shortDescription =
    summary.blurb ||
    (summary.traits.length ? sentenceFromTraits(summary.traits) : "") ||
    shorten(cleanProse(description)) ||
    "No description provided.";
  return {
    id,
    avatarFile: entry.avatar,
    name: entry.name,
    description,
    shortDescription,
    summary,
    personality: d.personality ?? entry.personality,
    scenario: d.scenario ?? entry.scenario,
    firstMessage: d.first_mes ?? entry.first_mes,
    alternateGreetings: Array.isArray(d.alternate_greetings)
      ? d.alternate_greetings.filter((g): g is string => typeof g === "string")
      : [],
    messageExample: d.mes_example ?? entry.mes_example,
    avatarPath: `/api/avatar/${encodeURIComponent(id)}`,
    archived,
  };
}

/**
 * Every character from ST, each annotated with its archived flag. Callers
 * decide what to show: the library grid hides archived ones, the archived
 * view shows only those, and the chats list keeps all so history resolves.
 */
export async function listCharacters(): Promise<Character[]> {
  const [entries, archivedIds] = await Promise.all([
    fetchAllStCharacters(),
    readArchivedIds(),
  ]);
  return entries
    .filter((c) => c?.avatar && c?.name)
    .map((entry) => toCharacter(entry, archivedIds.has(idFromAvatar(entry.avatar))))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getCharacter(id: string): Promise<Character | null> {
  const avatarFile = `${id}.png`;
  try {
    const [entry, archivedIds] = await Promise.all([
      fetchStCharacter(avatarFile),
      readArchivedIds(),
    ]);
    if (!entry?.name) return null;
    return toCharacter(entry, archivedIds.has(id));
  } catch {
    return null;
  }
}

/**
 * Permanently delete a character from SillyTavern. This unlinks the card PNG
 * (irreversible) and, by default, also clears its loob-side chat sessions and
 * archive entry so nothing dangles. Pass deleteChats=false to keep ST-side
 * chat files.
 */
export async function deleteCharacterCard(
  id: string,
  { deleteChats = true }: { deleteChats?: boolean } = {}
): Promise<void> {
  if (id.includes("/") || id.includes("\\") || id.includes("..")) {
    throw new Error("Invalid character id");
  }
  const res = await st.fetch("/api/characters/delete", {
    method: "POST",
    body: { avatar_url: `${id}.png`, delete_chats: deleteChats },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`ST delete failed (${res.status}): ${text.slice(0, 200)}`);
  }
  // The ST card set changed — drop the cached /api/characters/all response so
  // the deleted character stops showing up on the next navigation.
  revalidateTag(CHARACTERS_TAG);
  // Best-effort local cleanup — a failure here shouldn't fail the delete.
  await Promise.all([
    removeFromArchive(id).catch(() => {}),
    deleteChats ? deleteChatsForCharacter(id).catch(() => {}) : Promise.resolve(),
  ]);
}

/**
 * Create a brand-new character card on the SillyTavern server.
 *
 * Posts multipart form data to ST's `/api/characters/create`. The avatar file
 * (if any) must live under the `avatar` field — that's the single field ST's
 * global multer middleware listens on. Every other field is a plain text body
 * field consumed by `charaFormatData`. ST replies with the saved avatar
 * filename (e.g. "Seraphina.png") as plain text, which doubles as the id.
 */
export async function createCharacterCard(
  input: CharacterCardInput,
  avatar: File | null
): Promise<{ characterId: string; avatarFile: string }> {
  const form = new FormData();

  if (avatar) {
    form.append("avatar", avatar, avatar.name || "avatar.png");
  }

  form.append("ch_name", input.name);
  form.append("description", input.description);
  form.append("personality", input.personality);
  form.append("scenario", input.scenario);
  form.append("first_mes", input.firstMessage);
  form.append("mes_example", input.messageExample);
  form.append("creator_notes", input.creatorNotes);
  form.append("system_prompt", input.systemPrompt);
  form.append("post_history_instructions", input.postHistoryInstructions);
  form.append("creator", input.creator);
  form.append("character_version", input.characterVersion);
  // ST splits a comma-separated string back into a tags array.
  form.append("tags", input.tags.join(", "));
  // Repeated fields arrive at multer as an array — exactly what ST expects.
  for (const greeting of input.alternateGreetings) {
    form.append("alternate_greetings", greeting);
  }
  form.append("talkativeness", String(input.talkativeness));
  form.append("fav", input.fav ? "true" : "false");
  form.append("world", input.world);
  form.append("depth_prompt_prompt", input.depthPrompt.prompt);
  form.append("depth_prompt_depth", String(input.depthPrompt.depth));
  form.append("depth_prompt_role", input.depthPrompt.role);

  const res = await st.fetch("/api/characters/create", {
    method: "POST",
    body: form,
  });
  const text = (await res.text()).trim();
  if (!res.ok) {
    throw new Error(`ST create failed (${res.status}): ${text.slice(0, 200)}`);
  }
  // ST sends the avatar filename as a bare string; strip any stray quotes.
  const avatarFile = text.replace(/^"|"$/g, "");
  if (!avatarFile) {
    throw new Error("ST returned an empty filename for the new character.");
  }
  // A new card exists on ST — invalidate the cached listing so it appears.
  revalidateTag(CHARACTERS_TAG);
  return { characterId: idFromAvatar(avatarFile), avatarFile };
}

export async function fetchAvatarFromSt(id: string): Promise<Response | null> {
  if (id.includes("/") || id.includes("\\") || id.includes("..")) return null;
  const res = await st.getRaw(`/characters/${encodeURIComponent(`${id}.png`)}`);
  if (!res.ok) return null;
  return res;
}
