import { describe, expect, it } from "vitest";
import { resolveReplyCap } from "@/lib/billing/reply-cap";
import { chatReasoningDisabled, forChatTurn } from "@/lib/billing/char-catalog";
import { REPLY_TOKENS_CEILING } from "@/lib/prompts/context-budget";

// An explicit 1024: the shipped default is now 0 (= model max), covered below.
const base = { userMaxTokens: 1024, chatOverride: null, maxContextTokens: 200_000, modelMaxOutput: null, charModel: null };
const reasoning = { reasoning: true, reasoningReserveMultiplier: 3 };

describe("resolveReplyCap", () => {
  it("explicit setting: visible = user setting, provider = visible on a non-reasoning model", () => {
    expect(resolveReplyCap(base)).toEqual({ visible: 1024, provider: 1024, reasoningBudget: 0, source: "default" });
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

  // The 2026-09-05 half-finished reply: one shared max_tokens pot, 857 of 900
  // spent thinking, 43 left for the reply. The partition is what fixes it.
  it("partitions the widening into a reasoning budget so the reply keeps its room", () => {
    const r = resolveReplyCap({ ...base, userMaxTokens: 300, charModel: reasoning });
    expect(r).toMatchObject({ visible: 300, provider: 900, reasoningBudget: 600 });
    expect(r.visible + r.reasoningBudget).toBe(r.provider);
  });
  it("sends no reasoning budget on a non-reasoning model", () => {
    expect(resolveReplyCap({ ...base, userMaxTokens: 300 }).reasoningBudget).toBe(0);
  });
  it("shrinks the reasoning budget, never the reply, when the model's output limit binds", () => {
    const r = resolveReplyCap({ ...base, userMaxTokens: 1024, charModel: reasoning, modelMaxOutput: 2000 });
    expect(r).toMatchObject({ visible: 1024, provider: 2000, reasoningBudget: 976 });
  });
  // DRIFT GUARD: the wallet hold reserves ceil(visible × multiplier) for the
  // completion (chat-billing.ts reserveTurn). The provider cap must be that same
  // number — the partition must never widen what is sent past what is held.
  it("the provider cap equals the wallet hold's completion reserve", () => {
    for (const visible of [1, 192, 300, 512, 768, 1280]) {
      const r = resolveReplyCap({ ...base, userMaxTokens: visible, charModel: reasoning });
      expect(r.provider).toBe(Math.ceil(visible * reasoning.reasoningReserveMultiplier));
    }
  });

  // 2026-09-05: DeepSeek V4 Pro's thinking is not boundable through OpenRouter,
  // so chat turns on it run with reasoning OFF. The chat route derives ONE view
  // of the model and hands it to the cap, the hold and the timeout, so none of
  // them can widen for thinking that is not going to happen.
  describe("reasoningInChat: false", () => {
    const off = { reasoning: true, reasoningReserveMultiplier: 3, reasoningInChat: false };
    it("the chat view is a non-reasoning model with a ×1 hold", () => {
      expect(forChatTurn(off)).toEqual({ ...off, reasoning: false, reasoningReserveMultiplier: 1 });
      expect(forChatTurn(reasoning)).toBe(reasoning); // identity when reasoning stays on
    });
    it("no widening, no partition — the whole pot is the reply", () => {
      const r = resolveReplyCap({ ...base, userMaxTokens: 300, charModel: forChatTurn(off) });
      expect(r).toMatchObject({ visible: 300, provider: 300, reasoningBudget: 0 });
    });
    it("the provider call is told to disable reasoning, only then", () => {
      expect(chatReasoningDisabled(off)).toBe(true);
      expect(chatReasoningDisabled(reasoning)).toBe(false);
      expect(chatReasoningDisabled({ reasoning: false, reasoningInChat: false })).toBe(false);
      expect(chatReasoningDisabled(null)).toBe(false);
    });
  });
});
