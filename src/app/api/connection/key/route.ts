import { NextResponse } from "next/server";
import { getProvider } from "@/lib/providers";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { logUpstreamError, messageForCode } from "@/lib/upstream-error";
import { readMaskedSecrets, writeSecret, deleteSecret } from "@/lib/secrets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Resolve the requesting user id, or a 401 short-circuit when unauthenticated.
async function resolveUser(): Promise<{ userId: string } | { error: NextResponse }> {
  try {
    return { userId: await requireUserIdApi() };
  } catch {
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
}

/**
 * API-key management. Keys are stored via the secret seam (`@/lib/secrets`),
 * which routes to the char store and/or ST per the §5c decoupling flags. Keys
 * are never cross-readable between users (per-user store) and the raw value is
 * never returned to the browser — only a masked view.
 */

// GET — which providers have a key saved (masked), keyed by source id.
export async function GET() {
  const auth = await resolveUser();
  if ("error" in auth) return auth.error;
  try {
    const keys = await readMaskedSecrets(auth.userId);
    return NextResponse.json({ keys });
  } catch (err) {
    logUpstreamError("connection/key-read", null, err);
    return NextResponse.json(
      { keys: {}, error: messageForCode("backend_unreachable") },
      { status: 502 }
    );
  }
}

// POST — save a key for a provider. Body: { source, value, label? }
export async function POST(req: Request) {
  const auth = await resolveUser();
  if ("error" in auth) return auth.error;
  let body: { source?: string; value?: string; label?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const provider = body.source ? getProvider(body.source) : undefined;
  if (!provider) {
    return NextResponse.json({ error: "Unknown provider" }, { status: 400 });
  }
  if (!provider.secretKey) {
    return NextResponse.json({ error: "This provider does not use an API key" }, { status: 400 });
  }
  if (typeof body.value !== "string" || !body.value.trim()) {
    return NextResponse.json({ error: "Key value required" }, { status: 400 });
  }

  try {
    const { id } = await writeSecret(
      auth.userId,
      provider.secretKey,
      body.value.trim(),
      body.label?.trim() || `${provider.label} (Char)`
    );
    return NextResponse.json({ ok: true, id });
  } catch (err) {
    logUpstreamError("connection/key-write", null, err);
    return NextResponse.json(
      { error: "Could not save the key. Try again in a moment." },
      { status: 502 }
    );
  }
}

// DELETE — remove a saved key. Body: { source, id? }
export async function DELETE(req: Request) {
  const auth = await resolveUser();
  if ("error" in auth) return auth.error;
  let body: { source?: string; id?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const provider = body.source ? getProvider(body.source) : undefined;
  if (!provider?.secretKey) {
    return NextResponse.json({ error: "Unknown provider" }, { status: 400 });
  }
  try {
    await deleteSecret(auth.userId, provider.secretKey, body.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    logUpstreamError("connection/key-delete", null, err);
    return NextResponse.json(
      { error: "Could not remove the key. Try again in a moment." },
      { status: 502 }
    );
  }
}
