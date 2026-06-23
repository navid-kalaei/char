import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { stForCurrentUser } from "@/lib/auth/st-provision";
import { getProvider } from "@/lib/providers";
import {
  DEFAULT_CONNECTION,
  readSettings,
  writeSettings,
  withRecentModel,
  type AppSettings,
  type ConnectionSettings,
} from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Switch the live connection from inside a chat — the chat-header model picker.
// Three ways in, all of which just rewrite `settings.connection` (the next
// /api/chat request reads it via readEffectiveSettings, so no reload needed):
//   { profileId }      → jump to a whole saved profile (provider + model + params)
//   { source, model }  → switch provider AND model together (cross-source pick)
//   { model }          → keep the provider, swap only the model (legacy one-off)
//
// The { source, model } form is the important one: a model is meaningless detached
// from its source, so switching them together is the only correct way to pick a
// model from a different provider than the active one. Whatever lands is recorded
// in the recents list (same write) so the picker can surface it next time.
interface ActiveBody {
  profileId?: string;
  source?: string;
  model?: string;
}

// Source-specific routing fields. When we point an ad-hoc connection at a new
// source with no saved profile, these carried over from the OLD source and must
// be cleared — a stale reverse proxy or Azure deployment would mis-route the call.
const ROUTING_FIELDS = [
  "reverseProxy",
  "proxyPassword",
  "customUrl",
  "customIncludeHeaders",
  "customIncludeBody",
  "azureBaseUrl",
  "azureDeploymentName",
  "azureApiVersion",
  "workersAiAccountId",
] as const;

export async function POST(req: Request) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: ActiveBody;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const settings = await readSettings(userId);

  // Compute the connection update + which profile (if any) it mirrors. Each
  // branch returns the FULL connection to write so writeSettings replaces every
  // field (it merges over current, but we hand it a complete object).
  let update: { connection: ConnectionSettings; activeProfileId: string };

  if (body.profileId) {
    const profile = settings.connectionProfiles.find((p) => p.id === body.profileId);
    if (!profile) {
      return NextResponse.json({ error: "Unknown connection profile" }, { status: 404 });
    }
    // readSettings is unredacted, so profile.connection carries the real proxy
    // password — copy the whole bundle so the switch matches the saved profile.
    update = { connection: { ...profile.connection }, activeProfileId: profile.id };
  } else if (typeof body.source === "string" && body.source.trim()) {
    const source = body.source.trim();
    const model = typeof body.model === "string" ? body.model.trim() : "";
    if (!model) {
      return NextResponse.json({ error: "Provide a model for the source" }, { status: 400 });
    }
    const resolved = await resolveSourceModel(userId, settings, source, model);
    if ("error" in resolved) return resolved.error;
    update = resolved.update;
  } else if (typeof body.model === "string" && body.model.trim()) {
    update = {
      connection: { ...settings.connection, model: body.model.trim() },
      activeProfileId: "",
    };
  } else {
    return NextResponse.json({ error: "Provide a profileId or model" }, { status: 400 });
  }

  const next = await writeSettings(userId, {
    connection: update.connection,
    activeProfileId: update.activeProfileId,
    recentModels: withRecentModel(
      settings.recentModels,
      { source: update.connection.source, model: update.connection.model },
      Date.now()
    ),
  });

  const sourceLabel = getProvider(next.connection.source)?.label ?? next.connection.source;
  return NextResponse.json({
    source: next.connection.source,
    sourceLabel,
    model: next.connection.model,
    activeProfileId: next.activeProfileId,
  });
}

/**
 * Build the connection for a cross-source { source, model } pick:
 *  - exact (source+model) match to a saved profile → switch to that profile
 *  - source-only match → reuse the profile's routing/sampling, override the model
 *  - no profile → ad-hoc connection pointed at the source, stale routing cleared
 *    (rejected if the source is unconfigured — no key and not managed)
 */
async function resolveSourceModel(
  userId: string,
  settings: AppSettings,
  source: string,
  model: string
): Promise<{ update: { connection: ConnectionSettings; activeProfileId: string } } | { error: NextResponse }> {
  const provider = getProvider(source);
  if (!provider) {
    return { error: NextResponse.json({ error: "Unknown provider" }, { status: 400 }) };
  }

  const bySource = settings.connectionProfiles.filter((p) => p.connection.source === source);
  const exact = bySource.find((p) => p.connection.model === model);
  if (exact) {
    return { update: { connection: { ...exact.connection }, activeProfileId: exact.id } };
  }
  if (bySource.length > 0) {
    return {
      update: { connection: { ...bySource[0].connection, model }, activeProfileId: "" },
    };
  }

  // No saved profile for this source — only allow an ad-hoc switch if the source
  // is actually usable: managed (char, no key) or the user has a key saved for it.
  if (!provider.managed && !(await hasKey(userId, provider.secretKey))) {
    return {
      error: NextResponse.json(
        { error: "That provider isn't configured yet. Add a key under Manage connections." },
        { status: 400 }
      ),
    };
  }

  const connection: ConnectionSettings = {
    ...settings.connection,
    source,
    model,
    managed: undefined,
  };
  for (const f of ROUTING_FIELDS) connection[f] = DEFAULT_CONNECTION[f];
  return { update: { connection, activeProfileId: "" } };
}

/** Whether the user has at least one active key saved for `secretKey` in ST. */
async function hasKey(userId: string, secretKey: string): Promise<boolean> {
  if (!secretKey) return false;
  try {
    const st = await stForCurrentUser(userId);
    const res = await st.fetch("/api/secrets/read", { method: "POST", body: {} });
    if (!res.ok) return false;
    const state = (await res.json().catch(() => ({}))) as Record<
      string,
      { active?: boolean }[] | null
    >;
    const entries = state[secretKey];
    return Array.isArray(entries) && entries.length > 0;
  } catch {
    return false;
  }
}
