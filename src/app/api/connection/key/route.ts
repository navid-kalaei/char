import { NextResponse } from "next/server";
import { st } from "@/lib/st";
import { getProvider } from "@/lib/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * API-key management, proxied to SillyTavern's secrets store. Keys never touch
 * Loob's own data dir — ST holds them server-side, keyed per provider.
 */

interface SecretState {
  id: string;
  value: string; // masked
  label: string;
  active: boolean;
}

// GET — which providers have a key saved (masked), keyed by source id.
export async function GET() {
  try {
    const res = await st.fetch("/api/secrets/read", { method: "POST", body: {} });
    if (!res.ok) {
      return NextResponse.json({ keys: {} });
    }
    const state = (await res.json()) as Record<string, SecretState[] | null>;
    return NextResponse.json({ keys: state });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not reach SillyTavern";
    return NextResponse.json({ keys: {}, error: message }, { status: 502 });
  }
}

// POST — save a key for a provider. Body: { source, value, label? }
export async function POST(req: Request) {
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
        label: body.label?.trim() || `${provider.label} (Loob)`,
      },
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      return NextResponse.json(
        { error: `Failed to save key (${res.status})`, detail: detail.slice(0, 200) },
        { status: 502 }
      );
    }
    const data = (await res.json().catch(() => ({}))) as { id?: string };
    return NextResponse.json({ ok: true, id: data.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not reach SillyTavern";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

// DELETE — remove a saved key. Body: { source, id? }
export async function DELETE(req: Request) {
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
    const res = await st.fetch("/api/secrets/delete", {
      method: "POST",
      body: { key: provider.secretKey, id: body.id ?? null },
    });
    if (!res.ok && res.status !== 204) {
      return NextResponse.json({ error: `Delete failed (${res.status})` }, { status: 502 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not reach SillyTavern";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
