// traceGeneration redacts a PRIVATE chat's text before the trace reaches any
// platform (private-encrypted-chats.md §5.3 "Run traces"), and keeps every
// non-text field margin sweeps and host health read.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db/index", () => ({ db: {} }));

import { FakePlatform, setPromptPlatform, traceGeneration } from "@/lib/prompts/platform";
import { PRIVATE_REDACTED } from "@/lib/chat/private-chat";

const CANARY = "canary-7f3e-private-text";
const fake = new FakePlatform();

const base = {
  userId: "u1",
  task: "chat_reply",
  model: "char-deep",
  input: JSON.stringify([{ role: "user", content: CANARY }]),
  output: `reply mentioning ${CANARY}`,
  sessionId: "chat:c1",
  flowId: "flow-1",
  flowName: "chat_turn",
  costMicro: 1234,
  durationMs: 567,
  metadata: { chatId: "c1", servedHost: "baseten", finishReason: "stop", reasoningTokens: 0, attempts: 1 },
};

async function lastTrace() {
  await Promise.resolve(); // writeTrace is fire-and-forget
  const t = fake.recordedTraces().at(-1);
  if (!t) throw new Error("no trace written");
  return t;
}

describe("traceGeneration — private chats", () => {
  beforeEach(() => {
    fake.reset();
    setPromptPlatform(fake);
  });

  it("redacts input and output, keeps cost/duration/model/ids/metadata", async () => {
    traceGeneration({ ...base, private: true });
    const t = await lastTrace();
    expect(t.input).toBe(PRIVATE_REDACTED);
    expect(t.output).toBe(PRIVATE_REDACTED);
    expect(JSON.stringify(t)).not.toContain(CANARY);
    expect(t).toMatchObject({
      model: "char-deep",
      costMicro: 1234,
      durationMs: 567,
      sessionId: "chat:c1",
      flowId: "flow-1",
      metadata: base.metadata,
    });
  });

  it("an empty private turn keeps output null (no text, no fake text)", async () => {
    traceGeneration({ ...base, output: null, private: true, level: "ERROR" });
    const t = await lastTrace();
    expect(t.input).toBe(PRIVATE_REDACTED);
    expect(t.output).toBeNull();
  });

  it("a normal chat's trace is untouched", async () => {
    traceGeneration({ ...base, private: false });
    const t = await lastTrace();
    expect(t.input).toBe(base.input);
    expect(t.output).toBe(base.output);
  });
});
