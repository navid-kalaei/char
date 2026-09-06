// THE zod boundary for a non-streaming, OpenAI-compatible completion body
// (fragility sweep 2026-07-19 #7). Four call sites used to `as GenerateResponse`
// the raw `res.json()` — mostly-defensive field access, but a non-object 200 body
// (JSON `null`, an array, an HTML error page from a proxy) threw a raw TypeError
// at `json.error`. Every non-streaming provider read goes through
// `readCompletionBody` instead; the local `interface GenerateResponse` copies are
// gone (`entity-extraction/classification.ts` re-exports this type).
//
// The schema is deliberately TOLERANT — the goal is safe access, not strictness
// that breaks a working provider. Unknown keys pass through (`looseObject`), and
// a malformed LEAF degrades to absent (`.catch`) rather than failing the whole
// body: a provider sending `prompt_tokens: "123"` should lose its usage report
// (the sites' tokenizer estimate takes over), not the entire completion. Only a
// body that isn't a JSON object at all is rejected.

import { z } from "zod";
import { classifyUpstreamError, logUpstreamError } from "@/lib/inference/upstream-error";

const optionalNumber = z.number().optional().catch(undefined);
// Stop-reason fields: string, or null (OpenRouter sends explicit nulls), or absent.
const stopReasonField = z.string().nullish().catch(undefined);

const choiceSchema = z
  .looseObject({
    message: z
      .looseObject({
        // `content: null` is a real provider value (tool-call turns) — keep it,
        // the `?? text ?? ""` chain at the sites handles it.
        content: z.string().nullish().catch(undefined),
      })
      .optional()
      .catch(undefined),
    /** Legacy text-completion shape some OpenAI-compatible proxies still emit. */
    text: z.string().optional().catch(undefined),
    finish_reason: stopReasonField,
    native_finish_reason: stopReasonField,
  })
  // A junk ELEMENT (null in the choices array) degrades to an empty choice, so
  // one bad entry can't discard a response that also carries a good one.
  .catch({});

export const completionResponseSchema = z.looseObject({
  choices: z.array(choiceSchema).optional().catch(undefined),
  /** Anthropic-native top-level stop reason ("end_turn" | "max_tokens" | …). */
  stop_reason: stopReasonField,
  usage: z
    .looseObject({
      prompt_tokens: optionalNumber,
      completion_tokens: optionalNumber,
      total_tokens: optionalNumber,
      /** OpenRouter's own billed cost in USD (with usage:{include:true}). */
      cost: optionalNumber,
      /** The host that ACTUALLY served (partsToJsonResponse writes it beside
       *  cost) — per-host attribution for task runs (2026-09-06). */
      provider: z.string().optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
  // A non-object `error` (some proxies send `error: "text"`) degrades to absent;
  // the response then reads as an empty answer, which the sites already treat as
  // a failed generation — the signal is lost but nothing crashes or leaks.
  error: z
    .looseObject({ message: z.string().optional().catch(undefined) })
    .optional()
    .catch(undefined),
});

export type CompletionResponse = z.infer<typeof completionResponseSchema>;

/** Shape label for the server-side log — never the body content itself. */
function describeShape(raw: unknown): string {
  if (raw === null) return "null";
  if (Array.isArray(raw)) return "array";
  return typeof raw;
}

/**
 * Read + validate the JSON body of a non-streaming completion `Response`.
 * On a non-JSON or non-object body: the raw payload is logged/reported
 * SERVER-SIDE only (`logUpstreamError`), and the throw carries the CLASSIFIED
 * friendly message — the sites' existing catch handlers (fallback chain,
 * fail-open moderation, task failure) treat it like any other provider error,
 * and no raw provider body can reach a client.
 */
export async function readCompletionBody(
  res: Response,
  scope: string,
): Promise<CompletionResponse> {
  let raw: unknown;
  try {
    raw = await res.json();
  } catch {
    raw = undefined; // non-JSON (HTML error page, empty body) → rejected below
  }
  const parsed = completionResponseSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  logUpstreamError(scope, res.status, `malformed completion body (${describeShape(raw)})`);
  throw new Error(classifyUpstreamError(res.status, "").message);
}

/** First-choice text of a completion (chat `message.content`, else the legacy
 *  `text` field), trimmed. The one extraction all four sites shared. */
export function completionText(json: CompletionResponse): string {
  const choice = json.choices?.[0];
  return (choice?.message?.content ?? choice?.text ?? "").trim();
}
