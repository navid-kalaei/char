import { NextResponse } from "next/server";
import type { StClient } from "@/lib/st";
import { stForCurrentUser } from "@/lib/auth/st-provision";
import { getProvider } from "@/lib/providers";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { logUpstreamError, messageForCode } from "@/lib/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Resolve the requesting user, returning their own ST client. A 401 short-circuit
// is returned as `error` when unauthenticated.
async function resolveUser(): Promise<{ st: StClient } | { error: NextResponse }> {
  try {
    const userId = await requireUserIdApi();
    return { st: await stForCurrentUser(userId) };
  } catch {
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
}

/**
 * API-key management, proxied to each user's OWN SillyTavern secrets store. Keys
 * never touch Char's data dir, and one user's keys live in a different ST data
 * dir from another's — so they're never cross-readable.
 */

interface SecretState {
  id: string;
  value: string; // masked
  label: string;
  active: boolean;
}

// GET — which providers have a key saved (masked), keyed by source id.
export async function GET() {
  const auth = await resolveUser();
  if ("error" in auth) return auth.error;
  const { st } = auth;
  try {
    const res = await st.fetch("/api/secrets/read", { method: "POST", body: {} });
    if (!res.ok) {
      return NextResponse.json({ keys: {} });
    }
    const state = (await res.json()) as Record<string, SecretState[] | null>;
    return NextResponse.json({ keys: state });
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
  const { st } = auth;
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
    const res = await st.fetch("/api/secrets/write", {
      method: "POST",
      body: {
        key: provider.secretKey,
        value: body.value.trim(),
        label: body.label?.trim() || `${provider.label} (Char)`,
      },
    });
    if (!res.ok) {
      logUpstreamError("connection/key-write", res.status, await res.text().catch(() => ""));
      return NextResponse.json(
        { error: "Could not save the key. Try again in a moment." },
        { status: 502 }
      );
    }
    const data = (await res.json().catch(() => ({}))) as { id?: string };
    return NextResponse.json({ ok: true, id: data.id });
  } catch (err) {
    logUpstreamError("connection/key-write", null, err);
    return NextResponse.json({ error: messageForCode("backend_unreachable") }, { status: 502 });
  }
}

// DELETE — remove a saved key. Body: { source, id? }
// With no id, removes EVERY stored entry for the provider. ST's own
// `deleteSecret(key, null)` only removes the *active* entry and re-activates
// the next one — and since every save/test appends a fresh entry, a single
// delete would silently resurrect an older key on the next page load.
export async function DELETE(req: Request) {
  const auth = await resolveUser();
  if ("error" in auth) return auth.error;
  const { st } = auth;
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
    let ids: (string | null)[] = [body.id ?? null];
    if (!body.id) {
      const read = await st.fetch("/api/secrets/read", { method: "POST", body: {} });
      const state = read.ok
        ? ((await read.json().catch(() => ({}))) as Record<string, SecretState[] | null>)
        : {};
      const entries = state[provider.secretKey];
      if (Array.isArray(entries) && entries.length > 0) {
        ids = entries.map((s) => s.id);
      }
    }
    for (const id of ids) {
      const res = await st.fetch("/api/secrets/delete", {
        method: "POST",
        body: { key: provider.secretKey, id },
      });
      if (!res.ok && res.status !== 204) {
        logUpstreamError("connection/key-delete", res.status, await res.text().catch(() => ""));
        return NextResponse.json(
          { error: "Could not remove the key. Try again in a moment." },
          { status: 502 }
        );
      }
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    logUpstreamError("connection/key-delete", null, err);
    return NextResponse.json({ error: messageForCode("backend_unreachable") }, { status: 502 });
  }
}
