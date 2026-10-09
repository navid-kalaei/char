import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AI_DISCLOSURE, SAFETY_HREF } from "./ai-disclosure";

// ── Drift guard: the AI disclosure (legal L5) stays mounted ──────────────────
//
// The duty is "tell the person, in the conversation, that it is an AI". A room
// redesign that drops the line is silent to every other check, so the mounts
// are pinned in source — same shape as app-shell-mounts.test.ts.

const SRC = join(__dirname, "..");
const read = (p: string) => readFileSync(join(SRC, p), "utf8");

describe("AI disclosure (L5)", () => {
  it("is mounted under the chat composer", () => {
    expect(read("app/chats/[id]/chat-panel.tsx")).toMatch(/<AiDisclosure\b/);
  });

  it("is on the published-story ribbon", () => {
    expect(read("app/(public)/s/[id]/[[...slug]]/page.tsx")).toMatch(/\{AI_DISCLOSURE_SHORT\}/);
  });

  it("links to an anchor /terms actually has", () => {
    const [path, anchor] = SAFETY_HREF.split("#");
    expect(path).toBe("/terms");
    expect(read("app/terms/page.tsx")).toContain(`id="${anchor}"`);
  });

  it("says AI and uses real characters, not entities (guard 16)", () => {
    expect(AI_DISCLOSURE).toMatch(/\bAI\b/);
    expect(AI_DISCLOSURE).not.toMatch(/&\w+;/);
  });
});
