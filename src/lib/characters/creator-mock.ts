// ponytail: what is LEFT of the creator's mock swap point.
//
// Creator v2 replaced the mocked whole-character generation and the nominee deal
// with REAL managed tasks (`creator-deal.ts`, `creator-build.ts`), and slice 7
// deleted the screens that consumed them. What remains serves the FULL EDITOR
// side door (`/characters/new/blank` and the "Fine-tune" door off the Build
// sheet), which Creator v2 deliberately left standing:
//
//   • `mockProposeLore` — still the swap point: a lorebook-proposal task that
//     does not exist yet. The build pipeline writes lore through the real
//     `creator_build_lore` task, so this is only the manual editor's affordance.
//   • `suggestedAvatarPrompt` — NOT a mock. It seeds the real generation modal's
//     prompt field for free (no metered derivation just to open a dialog).
//
// Deliberately NOT here: metering, entitlement, persistence.

/** A proposed lorebook entry, shaped like the `LorebookEntryInput` we POST. */
export interface LoreDraft {
  id: string;
  title: string;
  keys: string[];
  content: string;
}

/** Perceptible latency, so the skeleton and streaming states are actually
 *  reachable while developing against the mock. */
const LATENCY_MS = 900;
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

let seq = 0;
const nextId = () => `mock-${(seq += 1)}`;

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
 * The image prompt the generation modal opens with, pre-written from the character.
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
