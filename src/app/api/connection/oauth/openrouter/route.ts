import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { writeSecret } from "@/lib/connection/secrets";
import { logUpstreamError, messageForCode } from "@/lib/inference/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PostSchema = z.object({
  code: z.string().optional(),
  codeVerifier: z.string().optional(),
});

/**
 * Completes OpenRouter's OAuth (PKCE) flow. The browser sends the `code` it got
 * back from openrouter.ai plus the `codeVerifier` it generated before the
 * redirect. We exchange them for a real API key and store it server-side in
 * char's own encrypted secrets store (writeSecret) — the minted key never
 * lingers in client code.
 */
export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, PostSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;

  if (!body.code || !body.codeVerifier) {
    return NextResponse.json({ error: "Missing authorization code or verifier" }, { status: 400 });
  }

  let key: string;
  try {
    const exchange = await fetch("https://openrouter.ai/api/v1/auth/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: body.code,
        code_verifier: body.codeVerifier,
        code_challenge_method: "S256",
      }),
    });
    if (!exchange.ok) {
      logUpstreamError("oauth/openrouter", exchange.status, await exchange.text().catch(() => ""));
      return NextResponse.json(
        { error: "OpenRouter rejected the authorization. Try authorizing again." },
        { status: 502 }
      );
    }
    const data = (await exchange.json()) as { key?: string };
    if (!data.key) {
      return NextResponse.json({ error: "OpenRouter did not return a key" }, { status: 502 });
    }
    key = data.key;
  } catch (err) {
    logUpstreamError("oauth/openrouter", null, err);
    return NextResponse.json(
      { error: "Could not reach OpenRouter. Try again in a moment." },
      { status: 502 }
    );
  }

  // Persist the minted key via the secret seam (char store and/or ST per §5c flags).
  try {
    await writeSecret(userId, "api_key_openrouter", key, "OpenRouter (OAuth)");
  } catch (err) {
    logUpstreamError("oauth/secrets-write", null, err);
    return NextResponse.json(
      { error: "Got a key but could not save it. Try authorizing again." },
      { status: 502 }
    );
  }

  return NextResponse.json({ ok: true });
});
