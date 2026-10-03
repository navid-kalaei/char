// POST one studio turn: the user's message → assistant reply + hidden prompt
// (lib/studio/turns.ts owns the pipeline). A zero-balance send is persisted as
// a QUEUED turn (202-shaped success with queued:true), never an error — typing
// stays free and the prompt fires when credit lands.
//
// With `?stream=1` (the browser client) the response is a live text stream on
// the chat wire protocol instead: the assistant reply's decoded text arrives
// delta-by-delta while the model generates, then FINAL_MARKER + the SAME
// `{turn, queued}` JSON payload; failures ride ERROR_MARKER as
// `code<NUL>message`. Persistence/billing are identical on both shapes — the
// stream is a live view of the same pipeline, and a client disconnect never
// stops it (the turn still persists).

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { FINAL_MARKER, encodeError } from "@/lib/inference/protocol";
import { reportError } from "@/lib/report-error";
import { createReplyExtractor } from "@/lib/studio/reply-stream";
import { resolveStudioSession } from "@/lib/studio/sessions";
import { STUDIO_TURN_TEXT_MAX } from "@/lib/studio/studio-schema";
import { createStudioTurn, type CreateTurnResult } from "@/lib/studio/turns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ ref: string }> };

/**
 * STRICT on purpose. zod's default is to STRIP an unrecognised key, and this
 * body has an optional field — so a client sending the retired `referenceImageId`
 * spelling would have its reference silently dropped and get a perfectly
 * successful turn with no reference at all. That is not hypothetical: it is
 * exactly what happened to this route's own cross-character isolation test
 * during the §10 A2 cutover, which went green while asserting nothing. A stale
 * field name must be a 400, not a quiet no-op.
 */
const BodySchema = z
  .object({
    text: z.string().trim().min(1).max(STUDIO_TURN_TEXT_MAX),
    /** ↪ Reference (img2img): an owned image by its humane SHORT ref — the only
     *  client-sent reference datum; ownership is re-verified server-side
     *  (foreign/refused ≡ absent). It was a uuid before §10 A2. */
    referenceImageRef: z.string().min(1).max(128).optional(),
  })
  .strict();

type TurnErrorCode = Extract<CreateTurnResult, { ok: false }>["code"];
const STATUS: Record<TurnErrorCode, number> = {
  tier_unavailable: 503,
  rate_limited: 429,
  tier_restricted: 403,
  assistant_failed: 502,
  reference_not_found: 404,
};

export const POST = withUser(async (req, ctx: Ctx, userId) => {
  const { ref } = await ctx.params;
  const session = await resolveStudioSession(userId, ref);
  if (!session) return NextResponse.json({ error: "Session not found." }, { status: 404 });

  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });

  if (new URL(req.url).searchParams.get("stream") === "1") {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        // A gone client makes enqueue throw — swallow it and keep going, so the
        // turn still persists (same drain discipline as the chat pump).
        const send = (s: string) => {
          try {
            controller.enqueue(encoder.encode(s));
          } catch {
            /* client disconnected */
          }
        };
        try {
          const result = await createStudioTurn(
            userId,
            session,
            parsed.data.text,
            parsed.data.referenceImageRef,
            createReplyExtractor(send),
          );
          if (result.ok) {
            send(FINAL_MARKER + JSON.stringify({ turn: result.turn, queued: result.queued }));
          } else {
            send(encodeError(result.code, result.message));
          }
        } catch (err) {
          reportError("studio.turn/stream", err);
          send(encodeError("assistant_failed", "That one failed on my end — nothing was charged."));
        }
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
      },
    });
  }

  const result = await createStudioTurn(
    userId,
    session,
    parsed.data.text,
    parsed.data.referenceImageRef,
  );
  if (result.ok) {
    return NextResponse.json({ turn: result.turn, queued: result.queued });
  }
  const headers = result.retryAfterSec ? { "Retry-After": String(result.retryAfterSec) } : undefined;
  return NextResponse.json(
    {
      error: result.message,
      code: result.code,
      ...(result.retryAfterSec != null ? { retryAfterSec: result.retryAfterSec } : {}),
    },
    { status: STATUS[result.code], headers },
  );
});
