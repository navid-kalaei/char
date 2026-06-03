import { NextResponse } from "next/server";
import { stForCurrentUser } from "@/lib/auth/st-provision";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { logUpstreamError, messageForCode } from "@/lib/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Completes OpenRouter's OAuth (PKCE) flow. The browser sends the `code` it got
 * back from openrouter.ai plus the `codeVerifier` it generated before the
 * redirect. We exchange them for a real API key and store it server-side in
 * SillyTavern's secrets — the minted key never lingers in client code.
 */
export async function POST(req: Request) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: { code?: string; codeVerifier?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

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

  // Persist the minted key in SillyTavern's secrets store (the user's own).
  try {
    const st = await stForCurrentUser(userId);
    const w = await st.fetch("/api/secrets/write", {
      method: "POST",
      body: { key: "api_key_openrouter", value: key, label: "OpenRouter (OAuth)" },
    });
    if (!w.ok) {
      logUpstreamError("oauth/secrets-write", w.status, await w.text().catch(() => ""));
      return NextResponse.json(
        { error: "Got a key but could not save it. Try authorizing again." },
        { status: 502 }
      );
    }
  } catch (err) {
    logUpstreamError("oauth/secrets-write", null, err);
    return NextResponse.json({ error: messageForCode("backend_unreachable") }, { status: 502 });
  }

  return NextResponse.json({ ok: true });
}
