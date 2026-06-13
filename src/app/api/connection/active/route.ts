import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { getProvider } from "@/lib/providers";
import { readSettings, writeSettings } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Switch the live connection from inside a chat — the chat-header switcher.
// Either jump to a whole saved profile, or pick a one-off model on the current
// provider. Both just rewrite `settings.connection`; the next /api/chat request
// reads it (readEffectiveSettings is called per request), so no reload needed.
interface ActiveBody {
  /** Switch to this saved profile (provider + model + params, server-side key). */
  profileId?: string;
  /** Or: keep the provider, swap only the model (ad-hoc, untied to a profile). */
  model?: string;
}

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
  let next;

  if (body.profileId) {
    const profile = settings.connectionProfiles.find((p) => p.id === body.profileId);
    if (!profile) {
      return NextResponse.json({ error: "Unknown connection profile" }, { status: 404 });
    }
    // readSettings is unredacted, so profile.connection carries the real proxy
    // password — copy the whole bundle so the switch matches the saved profile.
    next = await writeSettings(userId, {
      connection: { ...profile.connection },
      activeProfileId: profile.id,
    });
  } else if (typeof body.model === "string" && body.model.trim()) {
    next = await writeSettings(userId, {
      connection: { ...settings.connection, model: body.model.trim() },
      activeProfileId: "",
    });
  } else {
    return NextResponse.json({ error: "Provide a profileId or model" }, { status: 400 });
  }

  const sourceLabel = getProvider(next.connection.source)?.label ?? next.connection.source;
  return NextResponse.json({
    source: next.connection.source,
    sourceLabel,
    model: next.connection.model,
    activeProfileId: next.activeProfileId,
  });
}
