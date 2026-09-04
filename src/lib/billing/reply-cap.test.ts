import { describe, expect, it } from "vitest";
import { resolveReplyCap } from "@/lib/billing/reply-cap";
import { REPLY_TOKENS_CEILING } from "@/lib/prompts/context-budget";

// An explicit 1024: the shipped default is now 0 (= model max), covered below.
const base = { userMaxTokens: 1024, chatOverride: null, maxContextTokens: 200_000, modelMaxOutput: null, charModel: null };
const reasoning = { reasoning: true, reasoningReserveMultiplier: 3 };

describe("resolveReplyCap", () => {
  it("explicit setting: visible = user setting, provider = visible on a non-reasoning model", () => {
    expect(resolveReplyCap(base)).toEqual({ visible: 1024, provider: 1024, source: "default" });
  });
  it("a reasoning model gets thinking room on the PROVIDER cap only", () => {
    const r = resolveReplyCap({ ...base, charModel: reasoning });
    expect(r.visible).toBe(1024);
    expect(r.provider).toBe(3072);
  });
  it("neither cap exceeds the model's real output limit", () => {
    const r = resolveReplyCap({ ...base, charModel: reasoning, modelMaxOutput: 2000 });
    expect(r).toMatchObject({ visible: 1024, provider: 2000 });
    expect(resolveReplyCap({ ...base, userMaxTokens: 5000, modelMaxOutput: 4096 }).visible).toBe(4096);
  });
  it("0 = model max, bounded by the ceiling; unknown model → the ceiling", () => {
    expect(resolveReplyCap({ ...base, userMaxTokens: 0, modelMaxOutput: 384_000 })).toMatchObject({ visible: REPLY_TOKENS_CEILING, source: "model_max" });
    expect(resolveReplyCap({ ...base, userMaxTokens: 0, modelMaxOutput: 4096 })).toMatchObject({ visible: 4096, source: "model_max" });
    expect(resolveReplyCap({ ...base, userMaxTokens: 0 })).toMatchObject({ visible: REPLY_TOKENS_CEILING, source: "model_max" });
  });
  it("an explicit value above the ceiling clamps to it", () => {
    expect(resolveReplyCap({ ...base, userMaxTokens: 99_999 }).visible).toBe(REPLY_TOKENS_CEILING);
  });
  it("the per-chat override beats the default, including an override of 0", () => {
    expect(resolveReplyCap({ ...base, chatOverride: 600 })).toMatchObject({ visible: 600, source: "chat" });
    expect(resolveReplyCap({ ...base, chatOverride: 0, modelMaxOutput: 8000 })).toMatchObject({ visible: 8000, source: "model_max" });
  });
  it("maxContextTokens still bounds the reply (legacy effectiveMaxCompletion behaviour)", () => {
    expect(resolveReplyCap({ ...base, userMaxTokens: 5000, maxContextTokens: 4096 }).visible).toBe(4096);
    expect(resolveReplyCap({ ...base, userMaxTokens: 5000, maxContextTokens: 0 }).visible).toBe(5000);
  });
  it("never returns less than 1", () => {
    expect(resolveReplyCap({ ...base, userMaxTokens: 0.4 }).visible).toBe(1);
  });
});
