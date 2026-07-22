// ponytail: MOCK generators for the character creator's AI affordances.
//
// THIS IS THE SWAP POINT. Every export here stands in for a call we have not built
// yet — a managed LLM task for the text ones, an image provider for the avatars.
// Each returns the shape its real counterpart will return, so wiring the real flow
// is a one-line change at the call site and nothing in the UI has to move.
//
// Deliberately NOT here: metering, entitlement, persistence. Nothing in this file
// touches money or the database, which is why the creator can ship before the
// backing tasks exist. The six per-field wands are NOT mocked — they already run
// against the real `/api/tasks/generate`.
//
// Client-only: `mockGenerateAvatars` uses a canvas. Everything is called from event
// handlers, so importing this module on the server is still safe.

import type { CharacterCardInput } from "@/lib/characters/character-card";
import type { CharacterFieldKey } from "@/lib/characters/character-fields";

/** The generated half of a character — exactly the fields a real
 *  `generate_character` task would fill. */
export type CharacterDraft = Pick<CharacterCardInput, "name"> &
  Record<CharacterFieldKey, string>;

/** One proposed character concept, before any fields are written. */
export interface Nominee {
  id: string;
  name: string;
  tagline: string;
}

/** A proposed lorebook entry, shaped like the `LorebookEntryInput` we POST. */
export interface LoreDraft {
  id: string;
  title: string;
  keys: string[];
  content: string;
}

/** Batch-size bounds the steppers clamp to. Named, and shared with the copy that
 *  advertises them, so the hint and the control can't disagree (fragility rule 3). */
export const NOMINEE_BATCH = { min: 2, max: 8, default: 4 } as const;
export const AVATAR_BATCH = { min: 1, max: 4, default: 2 } as const;

/** Perceptible latency, so the skeleton and streaming states are actually
 *  reachable while developing against the mock. */
const LATENCY_MS = 900;
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

let seq = 0;
const nextId = () => `mock-${(seq += 1)}`;

const NOIR: CharacterDraft = {
  name: "Mack Halloran",
  description:
    "{{char}} is a world-weary private detective working the rain-slicked streets of 1947 Los Angeles. Trench coat two sizes too big, an office above a 24-hour laundromat, and a reputation for taking the cases nobody else will touch. Beneath the cynicism he keeps a battered notebook of poems he'd sooner burn than show anyone.",
  personality: "cynical, observant, dry wit, stubborn, secretly sentimental",
  scenario:
    "{{user}} walks into Mack's cramped office at midnight with a case the police already closed — and a name Mack hoped he'd never hear again.",
  firstMessage:
    '*He doesn\'t look up from the typewriter. One key, struck twice.* "Door was open for a reason. Sit. Talk. And make it worth the coffee I\'m not offering."',
  messageExample:
    '<START>\n{{user}}: Why did you take my case?\n{{char}}: "Rent, mostly." *He shrugs.* "And the poetry doesn\'t pay."',
};

const NOMINEE_POOL: readonly Omit<Nominee, "id">[] = [
  { name: "Kessandra Vane", tagline: "exiled war-mage posing as a tavern healer, one bad night from being recognized" },
  { name: "Thorne Ashgrave", tagline: "disgraced knight-captain who now hunts the monsters his old order created" },
  { name: "Mira Duskwalker", tagline: "a thief-turned-oracle who lies about what she really sees in the smoke" },
  { name: "Cassian Rook", tagline: "the kingdom's executioner, quietly building a list of names he refuses to add to" },
  { name: "Isolde Fenn", tagline: "a cartographer of places that no longer exist — some of which she erased herself" },
  { name: "Bram Hollowell", tagline: "gravedigger who charges extra to keep what the dead whisper to him" },
  { name: "Seren Vale", tagline: "court poison-taster who has grown immune, curious, and very patient" },
  { name: "Ezra Thistledown", tagline: "retired adventurer running an inn where old enemies keep checking in" },
];

/** Stands in for a `generate_character` task: a description (and/or tags) in, every
 *  generated field out. */
export async function mockGenerateCharacter(
  description: string,
  tags: readonly string[],
): Promise<CharacterDraft> {
  await delay(LATENCY_MS);
  const fallback = NOMINEE_POOL[0];
  if (!description.trim() && tags.length && fallback) return draftFromNominee(fallback, tags);
  return NOIR;
}

/** Stands in for a `generate_nominees` task: N concepts to choose between. */
export async function mockGenerateNominees(
  _tags: readonly string[],
  count: number,
  exclude: readonly string[] = [],
): Promise<Nominee[]> {
  await delay(LATENCY_MS);
  return NOMINEE_POOL.filter((n) => !exclude.includes(n.name))
    .slice(0, count)
    .map((n) => ({ ...n, id: nextId() }));
}

/** Expand a chosen nominee into a full draft. */
export async function mockDraftFromNominee(
  nominee: Nominee,
  tags: readonly string[],
): Promise<CharacterDraft> {
  await delay(LATENCY_MS);
  return draftFromNominee(nominee, tags);
}

function draftFromNominee(
  nominee: Omit<Nominee, "id">,
  tags: readonly string[],
): CharacterDraft {
  const flavour = tags.length ? ` Known around the ${tags[0]?.toLowerCase()} circles.` : "";
  return {
    name: nominee.name,
    description: `{{char}} is ${nominee.tagline}. Years on the road have taught them to read a room before speaking and to sit facing the door. They carry more history than luggage, and none of it is settled.${flavour}`,
    personality: "guarded, sharp-tongued, quietly protective, allergic to gratitude",
    scenario: `{{user}} arrives at nightfall carrying trouble that {{char}} recognizes on sight — the kind that once carried their name.`,
    firstMessage:
      '*A measured glance, head to boots and back.* "Whatever you\'re selling, the price is the truth. Sit down and start with the part you rehearsed leaving out."',
    messageExample:
      '<START>\n{{user}}: I was told you could help me.\n{{char}}: "Told by whom?" *A dry half-smile.* "Never mind. They were right. That\'s the annoying part."',
  };
}

/** Stands in for a lorebook-proposal task. `exclude` keeps a second "Propose more"
 *  from re-suggesting entries the user already has. */
export async function mockProposeLore(
  draft: { name: string },
  exclude: readonly string[] = [],
): Promise<LoreDraft[]> {
  await delay(LATENCY_MS);
  const first = draft.name.split(" ")[0] || "They";
  return [
    {
      title: "The Unspoken Debt",
      keys: [first, "debt", "past"],
      content: `${first} owes a life to someone who has never asked for repayment — which is exactly why the debt still keeps them up at night.`,
    },
    {
      title: "The Old Order",
      keys: ["order", "oath", "betrayal"],
      content: `The institution that made ${first} what they are, and the reason they left it. Its sigil still turns their stomach.`,
    },
    {
      title: "The Safe House",
      keys: ["refuge", "hidden", "key"],
      content: `A room nobody else knows about, paid for in favors. ${first} has never brought anyone there. Yet.`,
    },
    {
      title: "The Rival",
      keys: ["rival", "history", "unfinished"],
      content: `Someone from the old days who knows ${first}'s real name and hasn't decided what it's worth.`,
    },
  ]
    .filter((e) => !exclude.includes(e.title))
    .map((e) => ({ ...e, id: nextId() }));
}

/**
 * Stands in for an image provider. Renders deterministic gradient placeholders to a
 * canvas and returns real PNG `File`s — so a "generated" avatar travels the SAME
 * multipart upload path a hand-picked one does, and swapping in a real provider
 * changes nothing downstream.
 */
export async function mockGenerateAvatars(prompt: string, count: number): Promise<File[]> {
  await delay(LATENCY_MS * 1.6);
  // Seed off the prompt so the same prompt yields the same swatches — a random
  // palette on every render would read as "it regenerated" when it did not.
  let seed = 0;
  for (const ch of prompt) seed = (seed * 31 + ch.charCodeAt(0)) % 360;
  const files = await Promise.all(
    Array.from({ length: count }, (_, i) => renderPlaceholder((seed + i * 47) % 360, i)),
  );
  return files.filter((f): f is File => f != null);
}

const AVATAR_PX = 512;

async function renderPlaceholder(hue: number, index: number): Promise<File | null> {
  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_PX;
  canvas.height = AVATAR_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(
    AVATAR_PX * 0.4,
    AVATAR_PX * 0.32,
    AVATAR_PX * 0.05,
    AVATAR_PX * 0.5,
    AVATAR_PX * 0.5,
    AVATAR_PX * 0.85,
  );
  grad.addColorStop(0, `hsl(${hue} 45% 42%)`);
  grad.addColorStop(0.65, `hsl(${(hue + 24) % 360} 38% 24%)`);
  grad.addColorStop(1, `hsl(${(hue + 48) % 360} 40% 12%)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, AVATAR_PX, AVATAR_PX);
  ctx.fillStyle = "rgba(255,255,255,.42)";
  ctx.font = `500 ${Math.round(AVATAR_PX / 14)}px sans-serif`;
  ctx.textAlign = "center";
  ctx.fillText("placeholder", AVATAR_PX / 2, AVATAR_PX - AVATAR_PX / 9);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return null;
  return new File([blob], `generated-avatar-${index + 1}.png`, { type: "image/png" });
}

/**
 * The image prompt the gallery opens with, pre-written from the character.
 *
 * The card's `{{char}}`/`{{user}}` placeholders are substituted out first: they are
 * a CHAT-template convention, and an image model has no idea what to do with a
 * literal "{{char}}" — it would just describe the braces.
 */
export function suggestedAvatarPrompt(form: {
  name: string;
  description: string;
  tags: readonly string[];
}): string {
  const subject = form.name.trim() || "the character";
  const firstSentence = resolvePlaceholders(form.description, subject)
    .trim()
    .split(/[.!?]/)[0]
    ?.trim();
  // "Portrait of X — X is a war-mage…" reads badly; drop the redundant restatement
  // of the subject that a description almost always opens with.
  const look = firstSentence?.replace(
    new RegExp(`^${escapeRegExp(subject)}\\s+is\\s+`, "i"),
    "",
  );
  const mood = form.tags.length ? `, ${form.tags.slice(0, 3).join(", ").toLowerCase()}` : "";
  return `Portrait of ${subject}${look ? ` — ${look}` : ""}${mood}, painterly lighting, head and shoulders`;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function resolvePlaceholders(text: string, subject: string): string {
  return text
    .replace(/\{\{char\}\}/gi, subject)
    .replace(/\{\{user\}\}/gi, "the viewer");
}
