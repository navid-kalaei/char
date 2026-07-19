import { afterEach, describe, expect, it, vi } from "vitest";
import {
  completionResponseSchema,
  completionText,
  readCompletionBody,
} from "@/lib/inference/completion-response";
import { messageForCode } from "@/lib/inference/upstream-error";

// Fragility sweep #7: the hostile-body suite. A provider (or proxy) answering
// 200 with JSON `null`, an array, or an HTML error page used to throw a raw
// TypeError at `json.error` past the `as GenerateResponse` cast. The contract
// now: such a body throws the CLASSIFIED friendly message (which the call
// sites' existing catch handlers treat as a provider failure) and the raw body
// never rides along in the thrown error.

function jsonResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("readCompletionBody — hostile 200 bodies", () => {
  for (const [label, body] of [
    ["JSON null", "null"],
    ["JSON array", '["sk-secret-should-not-leak"]'],
    ["JSON string", '"nope"'],
    ["HTML error page", "<html><body>502 Bad Gateway sk-secret-should-not-leak</body></html>"],
    ["empty body", ""],
  ] as const) {
    it(`${label} → classified error, no TypeError, no body leak`, async () => {
      const err = vi.spyOn(console, "error").mockImplementation(() => {});
      await expect(readCompletionBody(jsonResponse(body), "test")).rejects.toSatisfy(
        (e: unknown) => {
          expect(e).toBeInstanceOf(Error);
          expect(e).not.toBeInstanceOf(TypeError);
          const msg = (e as Error).message;
          expect(msg).toBe(messageForCode("unknown"));
          expect(msg).not.toContain("sk-secret-should-not-leak");
          return true;
        },
      );
      // The raw failure IS logged server-side — that's the observability half.
      expect(err).toHaveBeenCalled();
    });
  }
});

describe("readCompletionBody — tolerance (a working provider keeps working)", () => {
  it("parses the full OpenAI-compatible shape", async () => {
    const json = await readCompletionBody(
      jsonResponse(
        JSON.stringify({
          choices: [{ message: { content: " hi " }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.001 },
          unknown_provider_field: { anything: true },
        }),
      ),
      "test",
    );
    expect(completionText(json)).toBe("hi");
    expect(json.usage?.prompt_tokens).toBe(10);
    expect(json.usage?.cost).toBe(0.001);
    expect(json.error).toBeUndefined();
  });

  it("legacy text-completion field and null content both resolve", async () => {
    const legacy = await readCompletionBody(
      jsonResponse(JSON.stringify({ choices: [{ text: "legacy" }] })),
      "test",
    );
    expect(completionText(legacy)).toBe("legacy");
    const nullContent = await readCompletionBody(
      jsonResponse(JSON.stringify({ choices: [{ message: { content: null }, text: "fallback" }] })),
      "test",
    );
    expect(completionText(nullContent)).toBe("fallback");
  });

  it("malformed LEAVES degrade to absent instead of failing the body", async () => {
    const json = await readCompletionBody(
      jsonResponse(
        JSON.stringify({
          choices: "not-an-array",
          usage: { prompt_tokens: "123", completion_tokens: 5 },
          error: "string-error-shape",
        }),
      ),
      "test",
    );
    expect(json.choices).toBeUndefined();
    expect(json.usage?.prompt_tokens).toBeUndefined();
    expect(json.usage?.completion_tokens).toBe(5);
    // A non-object error degrades to absent — the empty answer is what fails.
    expect(json.error).toBeUndefined();
    expect(completionText(json)).toBe("");
  });

  it("a junk choices ELEMENT degrades to an empty choice, not a lost response", () => {
    const parsed = completionResponseSchema.safeParse({
      choices: [null, { message: { content: "kept" } }],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.choices).toHaveLength(2);
      expect(parsed.data.choices?.[1]?.message?.content).toBe("kept");
    }
  });

  it("error envelope surfaces message for the sites' throw", async () => {
    const json = await readCompletionBody(
      jsonResponse(JSON.stringify({ error: { message: "boom" } })),
      "test",
    );
    expect(json.error?.message).toBe("boom");
  });

  it("stop-reason fields survive for readFinishReason", async () => {
    const json = await readCompletionBody(
      jsonResponse(
        JSON.stringify({
          choices: [{ finish_reason: null, native_finish_reason: "max_tokens" }],
          stop_reason: "end_turn",
        }),
      ),
      "test",
    );
    expect(json.choices?.[0]?.native_finish_reason).toBe("max_tokens");
    expect(json.stop_reason).toBe("end_turn");
  });
});
