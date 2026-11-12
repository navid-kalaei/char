import { describe, expect, it } from "vitest";
import { previewFor } from "@/lib/chat/chat-preview";

const messages = [
  { role: "character" as const, content: "Hello.", at: 1 },
  { role: "user" as const, content: "CANARY-secret", at: 2 },
];

describe("previewFor", () => {
  it("shows the latest message for an ordinary chat", () => {
    const r = previewFor({ messages, private: false }, "Ann", "Bob");
    expect(r.preview).toBe("You: CANARY-secret");
    expect(r.isEmpty).toBe(false);
  });

  it("is blank for a private chat (no text-derived preview), still reporting isEmpty", () => {
    const r = previewFor({ messages, private: true }, "Ann", "Bob");
    expect(r.preview).toBe("");
    expect(r.isEmpty).toBe(false);
  });

  it("a private chat leaks no message text into the preview, whatever the last role", () => {
    const withCharLast = [...messages, { role: "character" as const, content: "CANARY-reply", at: 3 }];
    for (const m of [messages, withCharLast]) {
      expect(JSON.stringify(previewFor({ messages: m, private: true }, "Ann", "Bob"))).not.toContain("CANARY");
    }
  });
});
