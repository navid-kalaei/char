// POST /api/images/generate — one metered image generation (community slice 2b,
// image-generator.md §5). A thin HTTP mapper over lib/images/generate.ts:
// withUser supplies the verified identity (and the central 18+ lockout), zod
// validates the envelope, and generateImage owns every gate — a direct API call
// is enforced identically to the studio UI (2c). No new public route — nothing
// added to proxy.ts.

import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { getPublicImageCatalog } from "@/lib/images/image-catalog";
import {
  generateImage,
  type GenerateImageErrorCode,
} from "@/lib/images/generate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Belt-and-braces duration ceiling (§3.3): the provider wall clock is 90s
// (GENERATION_TIMEOUT_MS); this bounds the whole handler even if an upstream
// misbehaves in a way AbortSignal.timeout misses.
export const maxDuration = 120;

const BodySchema = z.object({
  modelId: z.string().min(1).max(100),
  // Exactly ONE subject: every generated image roots in an owned character
  // lineage or persona (§10.2 — the DB CHECK is the last line of defense).
  subject: z
    .object({
      characterLineageId: z.string().min(1).max(200).optional(),
      personaId: z.string().min(1).max(200).optional(),
    })
    .refine(
      (s) => (s.characterLineageId ? 1 : 0) + (s.personaId ? 1 : 0) === 1,
      "exactly one of characterLineageId or personaId is required",
    ),
  prompt: z.string().min(1).max(4_000),
  negative: z.string().max(2_000).optional(),
  seed: z.number().int().min(0).max(2_147_483_647).optional(),
});

const STATUS: Record<GenerateImageErrorCode, number> = {
  feature_disabled: 403,
  subject_not_found: 404,
  model_unavailable: 503,
  rate_limited: 429,
  busy: 503,
  insufficient_balance: 402,
  generation_failed: 502,
  screen_refused: 422,
};

/**
 * The roster probe, mirroring `GET /api/tasks/generate`'s entitlement probe: the
 * studio page server-renders the roster, but the inline avatar modal is mounted
 * from client-side flows (slices 3 and 5) and needs it at open time.
 *
 * Only the public projection ever serializes — no provider, checkpoint or render
 * params (image-generator.md §2). A transport failure is the CLIENT's to
 * distinguish from an empty roster (rule 13); this route never turns one into
 * the other.
 */
export const GET = withUser(async () => {
  return NextResponse.json({ models: await getPublicImageCatalog() });
});

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { modelId, subject, prompt, negative, seed } = parsed.data;

  const result = await generateImage(userId, {
    modelId,
    characterLineageId: subject.characterLineageId,
    personaId: subject.personaId,
    prompt,
    negative,
    seed,
  });
  if (result.ok) {
    return NextResponse.json({
      id: result.id,
      hash: result.hash,
      url: result.url,
      explicit: result.explicit,
      verdict: result.verdict,
    });
  }

  const headers = result.retryAfterSec ? { "Retry-After": String(result.retryAfterSec) } : undefined;
  return NextResponse.json(
    {
      error: result.message,
      code: result.code,
      ...(result.availableMicro != null ? { availableMicro: result.availableMicro } : {}),
      ...(result.requiredMicro != null ? { requiredMicro: result.requiredMicro } : {}),
      // Also in the body: the studio auto-retries a rate-limited generation and
      // fetch gives JS no portable access to the Retry-After header here.
      ...(result.retryAfterSec != null ? { retryAfterSec: result.retryAfterSec } : {}),
    },
    { status: STATUS[result.code], headers },
  );
});
