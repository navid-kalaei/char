import { describe, expect, it } from "vitest";
import { rejectsReasoningKnob, stripCodeFence, taskConnection } from "@/lib/prompts/task-call";
import { reasoningOutputCap, type CharModel } from "@/lib/billing/char-catalog";
import { DEFAULT_CONNECTION } from "@/lib/settings/settings-schema";
import { TASK_DEFS } from "@/lib/prompts/tasks";

// Audit F2/F3/F4/F5 — the four knobs a task call sets. These are unit-testable ON
// PURPOSE: the fake-inference seam short-circuits before the request body is built, so
// a suite that runs runTask end to end can never see the temperature or the cap it
// would have sent.

const CRED = { provider: "openrouter", reverseProxy: "", proxyPassword: "" };
const BACKEND = { model: "z-ai/glm-5.2" };

const model = (over: Partial<CharModel>): CharModel => ({
  id: "char-test",
  name: "test",
  description: "",
  enabled: true,
  showToUsers: false,
  price: { inputPerMillion: 1, outputPerMillion: 2 },
  backends: [{ credential: "or-primary", model: BACKEND.model, priority: 1 }],
  ...over,
});

describe("taskConnection — a task never inherits chat sampling (F2)", () => {
  // The bug: temperature resolved as `model.defaultSampling ?? the user's CHAT
  // connection`, and char-concept/char-screen/char-extract declare no defaultSampling —
  // so every JSON task ran at whatever the user set for roleplay.
  it("uses the task's temperature, not the caller's", () => {
    const conn = taskConnection({ temperature: 0.4 }, CRED, BACKEND, 384);
    expect(conn.temperature).toBe(0.4);
  });

  it("ignores a hot chat connection entirely — topP and penalties too", () => {
    // Sanity: a user CAN set these (this is the shape that used to leak in).
    const hot = { ...DEFAULT_CONNECTION, temperature: 1.7, topP: 0.5, frequencyPenalty: 1.2 };
    expect(hot.temperature).toBe(1.7);
    const conn = taskConnection({ temperature: 0 }, CRED, BACKEND, 128);
    expect(conn.temperature).toBe(0);
    expect(conn.topP).toBe(DEFAULT_CONNECTION.topP);
    expect(conn.frequencyPenalty).toBe(DEFAULT_CONNECTION.frequencyPenalty);
    expect(conn.presencePenalty).toBe(DEFAULT_CONNECTION.presencePenalty);
  });

  it("still resolves the backend: credential provider, real model id, the cap", () => {
    const conn = taskConnection({ temperature: 0.8 }, CRED, BACKEND, 1024);
    expect(conn.source).toBe("openrouter");
    expect(conn.model).toBe("z-ai/glm-5.2");
    expect(conn.maxTokens).toBe(1024);
  });

  it("temperature 0 survives — a screen must not fall back to a default", () => {
    // `?? base.temperature` would keep 0; `|| base.temperature` would not. The screens
    // are the whole reason this distinction matters.
    expect(taskConnection(TASK_DEFS.image_screen, CRED, BACKEND, 128).temperature).toBe(0);
  });
});

describe("reasoningOutputCap — the cap stretch (F4)", () => {
  it("stretches a reasoning model's cap by its declared multiplier", () => {
    expect(reasoningOutputCap(model({ reasoning: true, reasoningReserveMultiplier: 3 }), 600)).toBe(1800);
  });

  it("leaves a non-reasoning model flat, multiplier or not", () => {
    expect(reasoningOutputCap(model({}), 600)).toBe(600);
    expect(reasoningOutputCap(model({ reasoningReserveMultiplier: 3 }), 600)).toBe(600);
  });

  it("never SHRINKS a cap (absent or <1 multiplier)", () => {
    expect(reasoningOutputCap(model({ reasoning: true }), 600)).toBe(600);
    expect(reasoningOutputCap(model({ reasoning: true, reasoningReserveMultiplier: 0 }), 600)).toBe(600);
  });

  it("rounds up — never a fractional max_tokens", () => {
    expect(reasoningOutputCap(model({ reasoning: true, reasoningReserveMultiplier: 1.5 }), 601)).toBe(902);
  });
});

describe("rejectsReasoningKnob — one retry, only for the refused knob (F3)", () => {
  const withStatus = (status: number, message = "Task request failed"): Error =>
    Object.assign(new Error(message), { status });

  it("is true for the 4xx an endpoint answers the knob with", () => {
    expect(rejectsReasoningKnob(withStatus(400))).toBe(true);
    expect(rejectsReasoningKnob(withStatus(422))).toBe(true);
  });

  it("is true when the body says reasoning is mandatory (aion-2.0)", () => {
    expect(rejectsReasoningKnob(new Error("Reasoning is mandatory for this endpoint"))).toBe(true);
  });

  it("is FALSE for the failures the fallback chain owns", () => {
    // A retry here would double the paid attempts of every timeout and outage.
    expect(rejectsReasoningKnob(withStatus(429))).toBe(false);
    expect(rejectsReasoningKnob(withStatus(500))).toBe(false);
    expect(rejectsReasoningKnob(withStatus(504))).toBe(false);
    expect(rejectsReasoningKnob(new Error("socket hang up"))).toBe(false);
    expect(rejectsReasoningKnob("nope")).toBe(false);
    expect(rejectsReasoningKnob(null)).toBe(false);
  });
});

describe("stripCodeFence — the wrapping fence (F5)", () => {
  it("strips a ```json fence around the whole answer", () => {
    expect(stripCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
  });

  it("strips a bare fence, and one with trailing whitespace around it", () => {
    expect(stripCodeFence("```\n{}\n```")).toBe("{}");
    expect(stripCodeFence("  ```json\n{}\n```  \n")).toBe("{}");
  });

  it("leaves unfenced text alone", () => {
    expect(stripCodeFence('{"a":1}')).toBe('{"a":1}');
    expect(stripCodeFence("She looks up, unimpressed.")).toBe("She looks up, unimpressed.");
  });

  it("leaves a fence INSIDE prose alone — that fence is content", () => {
    const prose = "Try this:\n```js\nconst a = 1;\n```\nThen run it.";
    expect(stripCodeFence(prose)).toBe(prose);
  });

  it("strips only the OUTER fence of a nested one", () => {
    expect(stripCodeFence("```md\n```js\nx\n```\n```")).toBe("```js\nx\n```");
  });

  it("makes a fenced JSON answer pass the output contract it used to fail", () => {
    // creator_build_voice on glm-5.2, live 2026-08-26: fenced → `not a valid voice JSON`.
    const fenced = '```json\n{"lines":["a"]}\n```';
    expect(TASK_DEFS.studio_turn.output.safeParse(fenced).success).toBe(false);
    const payload = JSON.stringify({
      reply: "Here you go.",
      imagePrompt: "a lighthouse at dusk",
      style: null,
      orientation: null,
      decline: null,
      chips: ["closer", "wider"],
      useReference: true,
      traitChange: null,
    });
    expect(TASK_DEFS.studio_turn.output.safeParse("```json\n" + payload + "\n```").success).toBe(false);
    expect(TASK_DEFS.studio_turn.output.safeParse(stripCodeFence("```json\n" + payload + "\n```")).success).toBe(true);
  });
});
