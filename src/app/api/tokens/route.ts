import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { readEffectiveSettings } from "@/lib/settings";
import {
  activeTokenizer,
  getModelContextLimit,
  isExactTokenizer,
  preloadTokenizer,
} from "@/lib/tokenizer";
import { estimateTokens } from "@/lib/tokens";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Sanity bounds — the UI batches a form's fields into one call; nobody needs
// more than this, and it keeps the endpoint from being a free CPU burner.
const MAX_TEXTS = 64;
const MAX_TOTAL_CHARS = 500_000;

interface TokensRequest {
  /** Texts to count. Counts come back in the same order. */
  texts?: string[];
  /** Optional model override; defaults to the active connection's model. */
  model?: string;
}

/**
 * Count tokens for arbitrary texts under the active connection's model (or an
 * explicit override). Returns only numbers + tokenizer metadata — used by the
 * character/lorebook editors' per-field counters and the chat UI.
 */
export async function POST(req: Request) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: TokensRequest;
  try {
    body = (await req.json()) as TokensRequest;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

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

  await preloadTokenizer(model);

  return NextResponse.json({
    model,
    tokenizer: activeTokenizer(model),
    exact: isExactTokenizer(model),
    contextLimit: getModelContextLimit(model),
    counts: texts.map((t) => estimateTokens(t, model)),
  });
}
