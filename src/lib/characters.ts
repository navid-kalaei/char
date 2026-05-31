import { st } from "./st";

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
  messageExample?: string;
  avatarPath: string;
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

function toCharacter(entry: StCharacterEntry): Character {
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
    messageExample: d.mes_example ?? entry.mes_example,
    avatarPath: `/api/avatar/${encodeURIComponent(id)}`,
  };
}

export async function listCharacters(): Promise<Character[]> {
  const entries = await st.postJson<StCharacterEntry[]>("/api/characters/all", {});
  return entries
    .filter((c) => c?.avatar && c?.name)
    .map(toCharacter)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getCharacter(id: string): Promise<Character | null> {
  const avatarFile = `${id}.png`;
  try {
    const entry = await st.postJson<StCharacterEntry>("/api/characters/get", {
      avatar_url: avatarFile,
    });
    if (!entry?.name) return null;
    return toCharacter(entry);
  } catch {
    return null;
  }
}

export async function fetchAvatarFromSt(id: string): Promise<Response | null> {
  if (id.includes("/") || id.includes("\\") || id.includes("..")) return null;
  const res = await st.getRaw(`/characters/${encodeURIComponent(`${id}.png`)}`);
  if (!res.ok) return null;
  return res;
}
