// Slice 2 wire rules for private chats (private-chat.ts): what counts as
// ciphertext, which request bodies a private / normal chat accepts, and the
// prompt guard that keeps an envelope from ever reaching a model.

// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  allCiphertext,
  chatPatchIsCiphertext,
  containsCiphertext,
  MAX_PRIVATE_APPEND_MESSAGES,
  MAX_PRIVATE_TRANSCRIPT_CHARS,
  MAX_TITLE_ENVELOPE_CHARS,
  sealedChars,
  PrivateMessagesBodySchema,
  PrivateTurnBodySchema,
} from "@/lib/chat/private-chat";
import { ChatRequestSchema } from "@/lib/chat/prepare-chat-turn";
import { ENVELOPE_MIN_BYTES, ENVELOPE_PREFIX, MAX_ENVELOPE_CHARS } from "@/lib/private-chat/envelope";
import { MAX_MESSAGE_CHARS } from "@/lib/text-limits";
import { MAX_REQUEST_BODY_BYTES } from "@/lib/chat-import/limits";

const ENV = ENVELOPE_PREFIX + btoa(String.fromCharCode(2, ...Array.from({ length: ENVELOPE_MIN_BYTES - 1 }, (_, i) => i)));
const ENV2 = ENVELOPE_PREFIX + btoa(String.fromCharCode(2, ...Array.from({ length: ENVELOPE_MIN_BYTES + 2 }, (_, i) => 255 - i)));
const ID = "5b1c7a52-3f7c-4c55-9f0e-1d2b3c4d5e6f";

describe("chatPatchIsCiphertext — PATCH /api/chats/[id] on a private chat", () => {
  it("accepts envelopes in every text field", () => {
    expect(
      chatPatchIsCiphertext({
        title: ENV,
        authorsNote: ENV,
        editContent: ENV,
        addSwipe: { content: ENV },
        setSwipes: { swipes: [ENV, ENV2] },
      }),
    ).toBe(true);
  });

  it("refuses plaintext in each text field", () => {
    expect(chatPatchIsCiphertext({ title: "My chat" })).toBe(false);
    expect(chatPatchIsCiphertext({ authorsNote: "be gentle" })).toBe(false);
    expect(chatPatchIsCiphertext({ editContent: "hello" })).toBe(false);
    expect(chatPatchIsCiphertext({ addSwipe: { content: "hello" } })).toBe(false);
    expect(chatPatchIsCiphertext({ setSwipes: { swipes: [ENV, "hello"] } })).toBe(false);
  });

  it("a MIXED body is refused whole (one plaintext field among envelopes)", () => {
    expect(chatPatchIsCiphertext({ editContent: ENV, title: "leak" })).toBe(false);
    expect(chatPatchIsCiphertext({ title: ENV, addSwipe: { content: "leak" } })).toBe(false);
  });

  it("title / note may be cleared with \"\"; a message text may not be empty", () => {
    expect(chatPatchIsCiphertext({ title: "", authorsNote: "" })).toBe(true);
    expect(chatPatchIsCiphertext({ editContent: "" })).toBe(false);
  });

  it("text-free fields need nothing", () => {
    expect(chatPatchIsCiphertext({})).toBe(true);
    expect(allCiphertext([])).toBe(true);
  });
});

describe("the private turn body vs the normal one", () => {
  const privateBody = { transcript: [{ role: "user", content: "hi" }], mode: "reply" };

  it("a private chat takes the private body", () => {
    expect(PrivateTurnBodySchema.safeParse({ ...privateBody, replyMessageId: ID, authorsNote: "n" }).success).toBe(true);
  });

  it("a private chat REFUSES the normal body (a `message` would be stored as plaintext)", () => {
    expect(PrivateTurnBodySchema.safeParse({ message: "hi" }).success).toBe(false);
    expect(PrivateTurnBodySchema.safeParse({ ...privateBody, message: "hi" }).success).toBe(false);
    expect(PrivateTurnBodySchema.safeParse({ ...privateBody, dryRun: true }).success).toBe(false);
  });

  it("a normal chat REFUSES the private body (it composes from its own history)", () => {
    expect(ChatRequestSchema.safeParse({ message: "hi" }).success).toBe(true);
    expect(ChatRequestSchema.safeParse(privateBody).success).toBe(false);
  });

  it("bounds: a message, the count, the total under the platform body ceiling", () => {
    expect(PrivateTurnBodySchema.safeParse({ ...privateBody, transcript: [] }).success).toBe(false);
    expect(PrivateTurnBodySchema.safeParse({ ...privateBody, mode: "regenerate" }).success).toBe(false);
    expect(PrivateTurnBodySchema.safeParse({ ...privateBody, replyMessageId: "nope" }).success).toBe(false);
    const big = "x".repeat(100_000);
    const many = Array.from({ length: Math.ceil(MAX_PRIVATE_TRANSCRIPT_CHARS / big.length) + 1 }, () => ({
      role: "user",
      content: big,
    }));
    expect(PrivateTurnBodySchema.safeParse({ ...privateBody, transcript: many }).success).toBe(false);
    // Worst-case JSON (6 bytes a char) of the cap still fits the ceiling.
    expect(MAX_PRIVATE_TRANSCRIPT_CHARS * 6).toBeLessThanOrEqual(MAX_REQUEST_BODY_BYTES);
  });
});

describe("PrivateMessagesBodySchema — ciphertext append", () => {
  const m = { id: ID, role: "user", content: ENV };

  it("accepts envelopes, with swipes whose active entry IS the content", () => {
    expect(PrivateMessagesBodySchema.safeParse({ messages: [m] }).success).toBe(true);
    expect(
      PrivateMessagesBodySchema.safeParse({
        messages: [{ ...m, role: "character", swipes: [ENV2, ENV], swipeId: 1, at: 5, hidden: true }],
      }).success,
    ).toBe(true);
  });

  it("refuses plaintext content or a plaintext swipe", () => {
    expect(PrivateMessagesBodySchema.safeParse({ messages: [{ ...m, content: "hello" }] }).success).toBe(false);
    expect(
      PrivateMessagesBodySchema.safeParse({ messages: [{ ...m, role: "character", swipes: [ENV, "hello"] }] }).success,
    ).toBe(false);
  });

  it("refuses a broken swipe invariant, swipes on a user turn, a non-uuid id, extra keys", () => {
    const bad = [
      { ...m, role: "character", swipes: [ENV, ENV2], swipeId: 1 }, // content ≠ swipes[1]
      { ...m, swipes: [ENV] }, // user turn
      { ...m, swipeId: 0 }, // swipeId without swipes
      { ...m, id: "m1" },
      { ...m, plaintext: "x" },
    ];
    for (const message of bad) {
      expect(PrivateMessagesBodySchema.safeParse({ messages: [message] }).success).toBe(false);
    }
  });

  it("1 to MAX_PRIVATE_APPEND_MESSAGES per call", () => {
    expect(PrivateMessagesBodySchema.safeParse({ messages: [] }).success).toBe(false);
    const over = Array.from({ length: MAX_PRIVATE_APPEND_MESSAGES + 1 }, () => m);
    expect(PrivateMessagesBodySchema.safeParse({ messages: over }).success).toBe(false);
  });
});

describe("containsCiphertext — an envelope never reaches the composer's output", () => {
  it("flags an envelope anywhere in a composed message", () => {
    expect(containsCiphertext(["# Note\n" + ENV])).toBe(true);
    expect(containsCiphertext(["fine", `before ${ENV2} after`])).toBe(true);
  });

  it("leaves prose alone, including the bare prefix", () => {
    expect(containsCiphertext(["hello", "the code is enc:v2: something", ""])).toBe(false);
  });
});

describe("envelope bounds by field", () => {
  const envOf = (bytes: number) =>
    ENVELOPE_PREFIX + btoa(String.fromCharCode(2, ...Array.from({ length: bytes - 1 }, (_, i) => i % 256)));

  it("sealedChars is the formula MAX_ENVELOPE_CHARS uses (drift guard)", () => {
    expect(sealedChars(MAX_MESSAGE_CHARS)).toBe(MAX_ENVELOPE_CHARS);
  });

  it("a title envelope longer than a sealed CHAT_TITLE_MAX is refused; a message that long is fine", () => {
    const big = envOf(600);
    expect(big.length).toBeGreaterThan(MAX_TITLE_ENVELOPE_CHARS);
    expect(chatPatchIsCiphertext({ title: big })).toBe(false);
    expect(chatPatchIsCiphertext({ editContent: big })).toBe(true);
    expect(chatPatchIsCiphertext({ authorsNote: big })).toBe(true);
  });
});
