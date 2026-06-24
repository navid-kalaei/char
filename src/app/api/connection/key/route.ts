import { NextResponse } from "next/server";
import { z } from "zod";
import { getProvider } from "@/lib/providers";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { logUpstreamError, messageForCode } from "@/lib/upstream-error";
import { readMaskedSecrets, writeSecret, deleteSecret } from "@/lib/secrets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * API-key management. Keys are stored via the secret seam (`@/lib/secrets`),
 * which routes to the char store and/or ST per the §5c decoupling flags. Keys
 * are never cross-readable between users (per-user store) and the raw value is
 * never returned to the browser — only a masked view.
 */

// GET — which providers have a key saved (masked), keyed by source id.
export const GET = withUser(async (_req, _ctx, userId) => {
  try {
    const keys = await readMaskedSecrets(userId);
    return NextResponse.json({ keys });
  } catch (err) {
    logUpstreamError("connection/key-read", null, err);
    return NextResponse.json(
      { keys: {}, error: messageForCode("backend_unreachable") },
      { status: 502 }
    );
  }
});

// POST — save a key for a provider. Body: { source, value, label? }
const PostSchema = z.object({
  source: z.string().optional(),
  value: z.string().optional(),
  label: z.string().optional(),
});

export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, PostSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;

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
      userId,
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
});

// DELETE — remove a saved key. Body: { source, id? }
const DeleteSchema = z.object({
  source: z.string().optional(),
  id: z.string().optional(),
});

export const DELETE = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, DeleteSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;

  const provider = body.source ? getProvider(body.source) : undefined;
  if (!provider?.secretKey) {
    return NextResponse.json({ error: "Unknown provider" }, { status: 400 });
  }
  try {
    await deleteSecret(userId, provider.secretKey, body.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    logUpstreamError("connection/key-delete", null, err);
    return NextResponse.json(
      { error: "Could not remove the key. Try again in a moment." },
      { status: 502 }
    );
  }
});
