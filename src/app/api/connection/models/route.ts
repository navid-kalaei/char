import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { getProvider } from "@/lib/connection/providers";
import { DEFAULT_CONNECTION, readSettings, type ConnectionSettings } from "@/lib/settings/settings";
import { nativeListModels } from "@/lib/inference";
import { hasCachedCatalog, listModelsCached } from "@/lib/connection/model-capabilities";
import { readSecretValue } from "@/lib/connection/secrets";
import { getPublicCatalog } from "@/lib/billing/char-catalog";
import { logUpstreamError } from "@/lib/inference/upstream-error";
import { privateEligibilityMap } from "@/lib/inference/private-inference";
import { privateChatsEnabled } from "@/lib/chat/private-chat";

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
export const GET = withUser(async (req, _ctx, userId) => {
  const requested = new URL(req.url).searchParams.get("source")?.trim() || "";
  const settings = await readSettings(userId);
  const sourceId = requested || settings.connection.source;
  const provider = getProvider(sourceId);
  if (!provider) return NextResponse.json({ source: sourceId, models: [], listed: false });

  // Managed (char): models are the public catalog projection, not ST /status.
  if (provider.managed) {
    try {
      // Eligibility only while private chats are launched — otherwise nobody
      // pays for the ~1 MB roster read and the field is absent.
      const [catalog, eligibility] = await Promise.all([
        getPublicCatalog(),
        privateChatsEnabled() ? privateEligibilityMap() : Promise.resolve(null),
      ]);
      const models = catalog.map((m) => ({
        id: m.id,
        name: m.name,
        version: m.version,
        // A model the read did not cover is `unknown`, never "eligible".
        ...(eligibility ? { privateEligibility: eligibility.get(m.id) ?? "unknown" } : {}),
      }));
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
  const apiKey = provider.secretKey ? await readSecretValue(userId, provider.secretKey) : null;

  // Never probe a BYOK provider's model list without credentials for it. Some
  // providers (notably OpenRouter) expose a PUBLIC /models endpoint, so a keyless
  // request would otherwise surface their entire catalog to a user who can't use
  // it — exactly the "I see models I never configured" trap. Alternative routing
  // (reverse proxy / custom URL / Azure resource) counts as configured even with
  // no stored key; without either, fall back to curated suggestions only.
  const hasAltRouting = Boolean(
    conn.reverseProxy?.trim() || conn.customUrl?.trim() || conn.azureBaseUrl?.trim()
  );
  if (!apiKey && !hasAltRouting) {
    return NextResponse.json({ source: sourceId, models: suggested, listed: false });
  }

  try {
    // OpenRouter (and any cached public catalog): serve from the SHARED, global
    // cache instead of a fresh per-user keyed fetch — same data the budget caps
    // read, so picker + C/O_max never disagree, and the provider is hit ~once per
    // window for everyone. Keyed providers still enumerate per user below.
    if (hasCachedCatalog(sourceId)) {
      const cached = await listModelsCached(sourceId);
      if (cached.length > 0) return NextResponse.json({ source: sourceId, models: cached, listed: true });
    }
    // Enumerate the provider's own /models with the user's key.
    const models = (await nativeListModels(conn, apiKey)).models;
    // Fall back to suggestions if the live listing came back empty (no key for
    // this source yet, provider hiccup) — never show an empty section.
    if (models.length === 0)
      return NextResponse.json({ source: sourceId, models: suggested, listed: false });
    return NextResponse.json({ source: sourceId, models, listed: true });
  } catch (err) {
    logUpstreamError("connection/models", null, err);
    return NextResponse.json({ source: sourceId, models: suggested, listed: false });
  }
});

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
