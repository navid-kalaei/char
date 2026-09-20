import { describe, expect, it } from "vitest";

import { buildStyleGuard } from "@/lib/prompts/composer";
import {
  ANONYMOUS_SPEAKER,
  FALLBACK_USER_NAME,
  resolveUserName,
  shortCharName,
} from "@/lib/prompts/speaker-names";
import { normalizePlaceholders } from "@/lib/prompts/templating";

describe("resolveUserName", () => {
  it("prefers the active persona over the account name", () => {
    expect(resolveUserName("Mara", "Navid Kalaei")).toBe("Mara");
  });

  it("falls back to the FIRST token of the account display name", () => {
    expect(resolveUserName(null, "Navid Kalaei")).toBe("Navid");
    expect(resolveUserName(undefined, "Navid")).toBe("Navid");
    expect(resolveUserName(null, "  Ada  Lovelace ")).toBe("Ada");
  });

  it("treats a blank or whitespace-only persona as absent", () => {
    expect(resolveUserName("   ", "Navid Kalaei")).toBe("Navid");
    expect(resolveUserName("", "Navid Kalaei")).toBe("Navid");
  });

  it("falls through to second person when nothing usable remains", () => {
    expect(resolveUserName(null, null)).toBe(FALLBACK_USER_NAME);
    expect(resolveUserName(null, "   ")).toBe(FALLBACK_USER_NAME);
    expect(resolveUserName(undefined, undefined)).toBe(FALLBACK_USER_NAME);
  });

  // The whole point of the module: "User" is what the style guard used to state
  // to the model, which is why characters addressed the player as "User".
  it("never returns the literal 'User'", () => {
    const inputs: (string | null | undefined)[] = [null, undefined, "", "   ", "\t\n"];
    for (const persona of inputs) {
      for (const account of inputs) {
        expect(resolveUserName(persona, account)).not.toBe("User");
      }
    }
  });

  // The anonymous story label is the one place a generic word is CORRECT (it
  // must not be the account name) — but still never the "User" the model was
  // once told, and never something resolveUserName could return for a real
  // account, or a reader could mistake an anonymous story for one by "You".
  it("ANONYMOUS_SPEAKER is a generic label, not 'User'", () => {
    expect(ANONYMOUS_SPEAKER).not.toBe("User");
    expect(resolveUserName("Nav", "Someone Else")).not.toBe(ANONYMOUS_SPEAKER);
  });
});

describe("shortCharName", () => {
  it("takes the first token of a full card name", () => {
    expect(shortCharName("Vossin Marek")).toBe("Vossin");
    expect(shortCharName("  Ada  Lovelace ")).toBe("Ada");
  });

  it("returns a single-token name unchanged", () => {
    expect(shortCharName("Mara")).toBe("Mara");
  });
});

describe("buildStyleGuard", () => {
  // The exact regression: with no persona the guard used to read
  // "The user's name is User. ... Never narrate User's actions or speech."
  it("never tells the model the player is named 'User'", () => {
    const guard = buildStyleGuard("Mara", resolveUserName(null, null), 512);
    expect(guard).not.toContain("The user's name is User");
    expect(guard).not.toMatch(/\bUser\b/);
  });

  it("switches to second person when no name is known", () => {
    const guard = buildStyleGuard("Mara", FALLBACK_USER_NAME, 512);
    expect(guard).toContain("Address the user in second person.");
    expect(guard).toContain("Never narrate the user's actions or speech.");
    expect(guard).not.toContain("The user's name is");
  });

  it("states a resolved name when there is one", () => {
    const guard = buildStyleGuard("Mara", resolveUserName(null, "Navid Kalaei"), 512);
    expect(guard).toContain("The user's name is Navid.");
    expect(guard).toContain("Never narrate Navid's actions or speech.");
  });

  it("names the character's short form alongside the full card name", () => {
    const guard = buildStyleGuard("Vossin Marek", "Navid", 512);
    expect(guard).toContain("Reply as Vossin Marek; in dialogue they are usually called Vossin.");
  });

  it("does not add a short-name clause for a single-token character", () => {
    const guard = buildStyleGuard("Mara", "Navid", 512);
    expect(guard).toContain("Reply as Mara.");
    expect(guard).not.toContain("usually called");
  });
});

describe("normalizePlaceholders", () => {
  it("repairs every mangled brace form the model emits", () => {
    expect(normalizePlaceholders("{{User}} smiles")).toBe("{{user}} smiles");
    expect(normalizePlaceholders("{{ user }} smiles")).toBe("{{user}} smiles");
    expect(normalizePlaceholders("{user} smiles")).toBe("{{user}} smiles");
    expect(normalizePlaceholders("[user] smiles")).toBe("{{user}} smiles");
    expect(normalizePlaceholders("{{CHAR}}: hello")).toBe("{{char}}: hello");
    expect(normalizePlaceholders("[char] waits")).toBe("{{char}} waits");
  });

  it("repairs every occurrence, not just the first", () => {
    expect(normalizePlaceholders("{{User}} and {{User}}")).toBe("{{user}} and {{user}}");
  });

  it("leaves an already-canonical placeholder untouched", () => {
    const text = "{{user}} looks at {{char}}.";
    expect(normalizePlaceholders(text)).toBe(text);
  });

  // Ambiguous in prose — rewriting it would corrupt the card, not repair it.
  it("leaves a bare unbracketed word alone", () => {
    expect(normalizePlaceholders("The User Agreement is long.")).toBe(
      "The User Agreement is long.",
    );
  });
});

// ── Drift guard ─────────────────────────────────────────────────────────────
// The original bug was not one bad line: it was `?? "User"` hand-copied into
// ~10 modules with three different spellings, so the prompt and the UI
// disagreed about the same message. These are the modules that decide what the
// MODEL is told (or that render {{user}} for a viewer); each must route through
// resolveUserName rather than reintroduce its own literal.
describe("no module re-invents a user-name fallback", () => {
  const GUARDED = [
    "src/lib/prompts/prompt-composer.ts",
    "src/lib/prompts/composer.ts",
    "src/lib/chat/prepare-chat-turn.ts",
    "src/lib/memory/chat-memory.ts",
    "src/lib/memory/chat-summarisation.ts",
    "src/lib/memory/memory-job-runner.ts",
    "src/lib/entity-extraction/index.ts",
    "src/app/chats/chat-room.tsx",
    "src/app/chats/(index)/page.tsx",
    "src/app/chats/[id]/chat-panel.tsx",
    "src/app/(app)/characters/(index)/page.tsx",
    "src/app/(app)/ideas/[ideaRef]/cast/(index)/page.tsx",
    "src/app/api/chats/[id]/export/route.ts",
    "src/app/api/tokens/context/route.ts",
    // The frozen story transcript + its page: `persona.name || "User"` here
    // meant a persona-less publish would have addressed the reader as "User".
    "src/lib/community/published-chats.ts",
    "src/app/(public)/s/[id]/[[...slug]]/page.tsx",
  ];
  // The literal that actually regressed, in fallback position: `?? "User"`.
  // Deliberately NOT matching `|| "You"` — several of these files carry a
  // publisher BYLINE (`session.user.name || "You"`), which is correct chrome
  // for a viewer looking at their own row and never reaches a prompt. The
  // behavioural buildStyleGuard tests above are what pin the prompt itself.
  const FALLBACK = /(\?\?|\|\|)\s*"User"/;

  it.each(GUARDED.map((f) => [f] as const))(
    "%s has no hand-rolled name fallback",
    async (rel) => {
      const { readFile } = await import("node:fs/promises");
      const { join } = await import("node:path");
      const src = await readFile(join(process.cwd(), rel), "utf8");
      // Strip comment lines so the explanatory prose above each fix (which
      // quotes the old `?? "User"`) doesn't trip the guard on itself.
      const code = src.replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
      expect(code).not.toMatch(FALLBACK);
    },
  );
});
