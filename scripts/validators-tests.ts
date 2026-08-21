// Proves src/lib/validators.ts: the client-boundary response schemas accept a
// representative real payload and reject a malformed one. Pure (no DB / no
// network) — validators.ts imports only zod.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/validators-tests.ts

import {
  ConnectionKeysSchema,
  ModelsResponseSchema,
  AppliedConnectionSchema,
  UsageResultSchema,
  CharHealthResponseSchema,
  MemoryViewSchema,
  MemoryEntityResponseSchema,
  AuthoredLoreViewSchema,
} from "../src/lib/validators.ts";
import { PersonaInputSchema } from "../src/lib/personas/persona-types.ts";
import { LorebookEntryInputSchema } from "../src/lib/lorebooks/lorebook-types.ts";
import { AppSettingsSchema } from "../src/lib/settings/settings-schema.ts";
import { CharacterCardInputSchema } from "../src/lib/characters/character-card.ts";
import { MAX_DEPTH_SOURCE_CHARS } from "../src/lib/text-limits.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

/** Asserts schema.parse succeeds on `value`. */
function accepts(name: string, schema: { parse: (v: unknown) => unknown }, value: unknown) {
  try {
    schema.parse(value);
    check(name, true);
  } catch (err) {
    check(name, false, err instanceof Error ? err.message : String(err));
  }
}

/** Asserts schema.parse THROWS on `value`. */
function rejects(name: string, schema: { parse: (v: unknown) => unknown }, value: unknown) {
  try {
    schema.parse(value);
    check(name, false, "expected parse to throw");
  } catch {
    check(name, true);
  }
}

console.log("\nValidators — connection / model picker");
// The handles are validated as full SecretStates (not `unknown`) because the
// connection form picks the live key with `arr.find((s) => s.active)` — a handle
// missing `active` would silently render as "no key saved" rather than failing.
// readMaskedSecrets always sends all four fields, so this matches the wire.
accepts("ConnectionKeys: populated", ConnectionKeysSchema, {
  keys: {
    openai: [{ id: "k1", value: "sk-…abcd", label: "OpenAI", active: true }],
    anthropic: null,
  },
});
accepts("ConnectionKeys: empty body tolerated", ConnectionKeysSchema, {});
rejects("ConnectionKeys: handle missing `active` rejected", ConnectionKeysSchema, {
  keys: { openai: [{ id: "k1", value: "sk-…abcd", label: "OpenAI" }] },
});
accepts("ModelsResponse: list", ModelsResponseSchema, {
  models: [{ id: "gpt-4o", name: "GPT-4o" }, { id: "bare-id" }],
});
accepts("ModelsResponse: missing models tolerated", ModelsResponseSchema, {});
rejects("ModelsResponse: model without id rejected", ModelsResponseSchema, {
  models: [{ name: "no id" }],
});
accepts("AppliedConnection: full", AppliedConnectionSchema, {
  source: "char",
  sourceLabel: "Char — managed",
  model: "char-default",
  activeProfileId: "default",
});
rejects("AppliedConnection: missing field rejected", AppliedConnectionSchema, {
  source: "char",
  model: "x",
});

console.log("\nValidators — usage log");
accepts("UsageResult: with rows", UsageResultSchema, {
  totals: { requests: 2, tokens: 100, costUsd: 0.01 },
  rows: [
    {
      id: "u1",
      userId: "user1",
      createdAt: new Date(0).toISOString(),
      kind: "chat",
      provider: "openai",
      model: "gpt-4o",
      chatId: "c1",
      messageId: "m1",
      swipeId: 0,
      characterId: null,
      characterName: null,
      promptTokens: 40,
      completionTokens: 60,
      totalTokens: 100,
      tokenSource: "provider",
      ttftMs: 120,
      generationDurationMs: 1800,
      costUsd: 0.01,
      priceKnown: true,
      // Per-serve attribution (task→model→route): nullable, but REQUIRED keys —
      // this fixture predated them and had been failing before this sweep.
      task: null,
      servedModel: null,
      servedCredential: null,
    },
  ],
  limit: 50,
  offset: 0,
  total: 1,
});
accepts("UsageResult: empty rows", UsageResultSchema, {
  totals: { requests: 0, tokens: 0, costUsd: 0 },
  rows: [],
  limit: 50,
  offset: 0,
  total: 0,
});
rejects("UsageResult: totals wrong type rejected", UsageResultSchema, {
  totals: { requests: "two", tokens: 0, costUsd: 0 },
  rows: [],
  limit: 50,
  offset: 0,
  total: 0,
});

console.log("\nValidators — managed-catalog health");
accepts("CharHealth: report present", CharHealthResponseSchema, {
  report: {
    checkedAt: new Date(0).toISOString(),
    ok: true,
    present: true,
    durationMs: 1234,
    models: [
      {
        id: "char-default",
        name: "Default",
        enabled: true,
        showToUsers: true,
        available: true,
        backends: [
          { credential: "cred-a", model: "real-model", priority: 1, ok: true, status: 200, latencyMs: 42 },
        ],
      },
    ],
  },
});
accepts("CharHealth: report absent tolerated", CharHealthResponseSchema, {});
rejects("CharHealth: backend missing latencyMs rejected", CharHealthResponseSchema, {
  report: {
    checkedAt: new Date(0).toISOString(),
    ok: true,
    present: true,
    durationMs: 1,
    models: [
      {
        id: "m",
        name: "M",
        enabled: true,
        showToUsers: true,
        available: false,
        backends: [{ credential: "c", model: "x", priority: 1, ok: false, status: null }],
      },
    ],
  },
});

console.log("\nValidators — in-chat memory drawer");
// The route serves the FULL server-side MemoryEntity (salience, seq pointers,
// timestamps); the drawer's schema mirrors only what it renders and strips the
// rest — the intended tolerance, asserted below rather than assumed.
const serverEntity = {
  id: "e1",
  // The humane SHORT ref the drawer's routes address (§10 A2). Required by the
  // schema since the chats cutover; this fixture had not been updated.
  ref: "ent2345abcde",
  chatId: "c1",
  type: "character",
  name: "Mira",
  aliases: ["The Innkeeper"],
  description: "Runs the Silver Stag.",
  state: "behind the bar",
  pinned: true,
  salience: 7,
  origin: "extracted",
  sourceSeq: 12,
  firstSeenSeq: 3,
  lastSeenSeq: 12,
  promotedTo: null,
  createdAt: 0,
  updatedAt: 0,
};
const memoryView = {
  cast: [serverEntity],
  places: [],
  facts: [],
  autoExtractionPaused: false,
  memoryEnabled: true,
  // Required, and null when no scene is tracked yet — the route always sends the
  // key. (This fixture omitted it and had been failing before this sweep.)
  scene: null,
};
accepts("MemoryView: real route payload", MemoryViewSchema, memoryView);
const parsedView = MemoryViewSchema.parse(memoryView);
check("MemoryView: strips server-only fields (salience)", !("salience" in (parsedView.cast[0] ?? {})));
accepts("MemoryView: all groups empty", MemoryViewSchema, {
  cast: [],
  places: [],
  facts: [],
  autoExtractionPaused: true,
  memoryEnabled: false,
  scene: null,
});
rejects("MemoryView: unknown entity type rejected", MemoryViewSchema, {
  ...memoryView,
  facts: [{ ...serverEntity, type: "relationship" }],
});
rejects("MemoryView: missing memoryEnabled rejected", MemoryViewSchema, {
  cast: [],
  places: [],
  facts: [],
  autoExtractionPaused: false,
});
accepts("MemoryEntityResponse: PATCH shape", MemoryEntityResponseSchema, { entity: serverEntity });
accepts("MemoryEntityResponse: promote adds lineageId", MemoryEntityResponseSchema, {
  lineageId: "lin1",
  entity: { ...serverEntity, promotedTo: "lin1" },
});
rejects("MemoryEntityResponse: missing entity rejected", MemoryEntityResponseSchema, { ok: true });
accepts("AuthoredLoreView: books with entries", AuthoredLoreViewSchema, {
  books: [
    {
      id: "b1",
      name: "Silver Stag",
      globallyEnabled: false,
      entries: [
        { id: "en1", title: "The tavern", keys: ["stag"], content: "…", constant: false, enabled: true },
      ],
    },
  ],
  entryCount: 1,
});
accepts("AuthoredLoreView: no books", AuthoredLoreViewSchema, { books: [], entryCount: 0 });
rejects("AuthoredLoreView: entryCount as string rejected", AuthoredLoreViewSchema, {
  books: [],
  entryCount: "0",
});
rejects("AuthoredLoreView: entry missing enabled rejected", AuthoredLoreViewSchema, {
  books: [
    { id: "b1", name: "B", globallyEnabled: false, entries: [{ id: "e", title: "t", keys: [], content: "" , constant: false }] },
  ],
  entryCount: 0,
});

console.log("\nAt-depth prompt-source caps (§11.20)");
// The four at-depth sources (persona description, author's note, character's note,
// lorebook entry body) share ONE guard-rail ceiling. Each schema must ACCEPT text
// exactly at the cap and REJECT one character past it — the authoring guard §11.3's
// compose-time clamp never provided. A string exactly AT the cap and one OVER it:
const atCap = "a".repeat(MAX_DEPTH_SOURCE_CHARS);
const overCap = "a".repeat(MAX_DEPTH_SOURCE_CHARS + 1);

accepts("Persona description: at the cap accepted", PersonaInputSchema, { description: atCap });
rejects("Persona description: one over the cap rejected", PersonaInputSchema, { description: overCap });

accepts("Lorebook entry content: at the cap accepted", LorebookEntryInputSchema, { content: atCap });
rejects("Lorebook entry content: one over the cap rejected", LorebookEntryInputSchema, { content: overCap });

accepts("Author's note: at the cap accepted", AppSettingsSchema, { authorsNote: atCap });
rejects("Author's note: one over the cap rejected", AppSettingsSchema, { authorsNote: overCap });

accepts("Character's note: at the cap accepted", CharacterCardInputSchema, { depthPrompt: { prompt: atCap } });
rejects("Character's note: one over the cap rejected", CharacterCardInputSchema, {
  depthPrompt: { prompt: overCap },
});
// The create/edit route's schema is a real zod boundary (rule 6), not only a cap:
// a wrong-typed field is rejected at the edge, where before it was cast blindly.
rejects("Character card: wrong-typed name rejected (rule-6 boundary)", CharacterCardInputSchema, {
  name: 123,
});
accepts("Character card: representative body accepted", CharacterCardInputSchema, {
  name: "Seraphina",
  description: "A guardian of the woods.",
  depthPrompt: { prompt: "Remember the wounded arm.", depth: 4, role: "system" },
  tags: ["fantasy"],
});

// Drift guard for the shared ceiling: it must stay a fixed, deliberate value AND
// sit above what the largest catalog window can absorb, so a 131k-token power user
// is never blocked (task requirement). 131,072 tokens × ~4 chars/token ≈ 524k chars.
const LARGEST_CATALOG_WINDOW_TOKENS = 131_072;
const CHARS_PER_TOKEN = 4;
check("Depth-source cap: pinned at 1,000,000", MAX_DEPTH_SOURCE_CHARS === 1_000_000);
check(
  "Depth-source cap: above the largest window's char-equivalent",
  MAX_DEPTH_SOURCE_CHARS > LARGEST_CATALOG_WINDOW_TOKENS * CHARS_PER_TOKEN
);

console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}${pass} passed, ${fail} failed\x1b[0m\n`);
process.exit(fail === 0 ? 0 : 1);
