import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { readEffectiveSettings } from "@/lib/settings/settings";
import {
  activeTokenizer,
  getModelContextLimit,
  isExactTokenizer,
  preloadTokenizer,
} from "@/lib/prompts/tokenizer";
import { estimateTokens } from "@/lib/prompts/tokens";
import { resolveCatalogModel, catalogTokenizerId } from "@/lib/billing/char-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Sanity bounds — the UI batches a form's fields into one call; nobody needs
// more than this, and it keeps the endpoint from being a free CPU burner.
const MAX_TEXTS = 64;
const MAX_TOTAL_CHARS = 500_000;

const TokensRequestSchema = z.object({
  /** Texts to count. Counts come back in the same order. */
  texts: z.array(z.string()).optional(),
  /** Optional model override; defaults to the active connection's model. */
  model: z.string().optional(),
});

/**
 * Count tokens for arbitrary texts under the active connection's model (or an
 * explicit override). Returns only numbers + tokenizer metadata — used by the
 * character/lorebook editors' per-field counters and the chat UI.
 */
export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, TokensRequestSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;

  const texts = Array.isArray(body.texts) ? body.texts : null;
  if (!texts || texts.some((t) => typeof t !== "string")) {
    return NextResponse.json(
      { error: "texts must be an array of strings" },
      { status: 400 }
    );
  }
  if (texts.length > MAX_TEXTS) {
    return NextResponse.json(
      { error: `At most ${MAX_TEXTS} texts per request` },
      { status: 400 }
    );
  }
  const totalChars = texts.reduce((sum, t) => sum + t.length, 0);
  if (totalChars > MAX_TOTAL_CHARS) {
    return NextResponse.json(
      { error: `At most ${MAX_TOTAL_CHARS} characters per request` },
      { status: 400 }
    );
  }

  const model =
    typeof body.model === "string" && body.model.trim()
      ? body.model.trim()
      : (await readEffectiveSettings(userId)).connection.model;

  // Item 13 SITE B — if `model` is a managed catalog id (branded, e.g. "char-fast"),
  // resolve its real tokenizer so the counter is exact instead of dropping to char/4.
  const charModel = await resolveCatalogModel(model);
  const explicitTok = charModel ? catalogTokenizerId(charModel) : null;
  await preloadTokenizer(model, explicitTok);

  return NextResponse.json({
    model,
    tokenizer: activeTokenizer(model, explicitTok),
    exact: isExactTokenizer(model, explicitTok),
    contextLimit: getModelContextLimit(model),
    counts: texts.map((t) => estimateTokens(t, model, explicitTok)),
  });
});
