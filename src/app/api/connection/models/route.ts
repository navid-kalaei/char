import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { stForCurrentUser } from "@/lib/auth/st-provision";
import { getProvider } from "@/lib/providers";
import { DEFAULT_CONNECTION, readSettings, type ConnectionSettings } from "@/lib/settings";
import { buildStatusBody, parseModels } from "@/lib/connection";
import { nativeListModels } from "@/lib/inference";
import { nativeInference } from "@/lib/decouple-flags";
import { readSecretValue } from "@/lib/secrets";
import { getPublicCatalog } from "@/lib/billing/char-catalog";
import { logUpstreamError } from "@/lib/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Live model list for a connection source — powers the chat-header model picker.
//   GET /api/connection/models               → the active connection's source
//   GET /api/connection/models?source=openai → any specific source
//
// The `?source=` form lets the picker list EVERY configured provider at once
// (so Char's managed catalog is never buried under a BYOK provider). Per-source
// API keys all coexist in the user's ST secrets store, so enumerating a
// non-active source reuses whatever key is already saved for it — no re-entry.
//
// For sources ST can enumerate we ask /status; the managed "char" source comes
// from the admin catalog; everything else hands back curated suggestedModels (no
// probe-generate cost, unlike the connection-test route).
export async function GET(req: Request) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const requested = new URL(req.url).searchParams.get("source")?.trim() || "";
  const settings = await readSettings(userId);
  const sourceId = requested || settings.connection.source;
  const provider = getProvider(sourceId);
  if (!provider) return NextResponse.json({ source: sourceId, models: [], listed: false });

  // Managed (char): models are the public catalog projection, not ST /status.
  if (provider.managed) {
    try {
      const catalog = await getPublicCatalog();
      const models = catalog.map((m) => ({ id: m.id, name: m.name }));
      return NextResponse.json({ source: sourceId, models, listed: true });
    } catch (err) {
      logUpstreamError("connection/models-catalog", null, err);
      return NextResponse.json({ source: sourceId, models: [], listed: false });
    }
  }

  const suggested = (provider.suggestedModels ?? []).map((id) => ({ id }));
  if (!provider.listsModels) {
    return NextResponse.json({ source: sourceId, models: suggested, listed: false });
  }

  // The connection to enumerate with: the live one when asking about the active
  // source (carries its proxy/custom/azure routing), else a matching saved
  // profile's connection (so custom/Azure/Workers sources can still be listed
  // via their saved config), else a bare default pointed at the source.
  const conn = connectionForSource(settings, sourceId);

  try {
    let models: { id: string; name?: string }[];
    if (nativeInference()) {
      // Phase 2b: enumerate the provider's own /models with the user's key.
      const apiKey = provider.secretKey ? await readSecretValue(userId, provider.secretKey) : null;
      const listed = await nativeListModels(conn, apiKey);
      models = listed.models;
    } else {
      const st = await stForCurrentUser(userId);
      const res = await st.fetch("/api/backends/chat-completions/status", {
        method: "POST",
        body: buildStatusBody(conn),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      models = parseModels(data);
    }
    // Fall back to suggestions if the live listing came back empty (no key for
    // this source yet, provider hiccup) — never show an empty section.
    if (models.length === 0)
      return NextResponse.json({ source: sourceId, models: suggested, listed: false });
    return NextResponse.json({ source: sourceId, models, listed: true });
  } catch (err) {
    logUpstreamError("connection/models", null, err);
    return NextResponse.json({ source: sourceId, models: suggested, listed: false });
  }
}

/** Pick the ConnectionSettings to enumerate a given source with (see GET). */
function connectionForSource(
  settings: { connection: ConnectionSettings; connectionProfiles: { connection: ConnectionSettings }[] },
  sourceId: string
): ConnectionSettings {
  if (settings.connection.source === sourceId) return settings.connection;
  const profile = settings.connectionProfiles.find((p) => p.connection.source === sourceId);
  if (profile) return profile.connection;
  return { ...DEFAULT_CONNECTION, source: sourceId };
}
