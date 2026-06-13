import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { stForCurrentUser } from "@/lib/auth/st-provision";
import { getProvider } from "@/lib/providers";
import { readSettings } from "@/lib/settings";
import { buildStatusBody, parseModels } from "@/lib/connection";
import { logUpstreamError } from "@/lib/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Live model list for the current active provider — powers the "Models on
// <provider>" section of the chat-header switcher. For sources ST can enumerate
// we ask /status; otherwise we hand back the curated suggestedModels (no
// probe-generate cost, unlike the connection-test route).
export async function GET() {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const conn = (await readSettings(userId)).connection;
  const provider = getProvider(conn.source);
  if (!provider) return NextResponse.json({ models: [], listed: false });

  const suggested = (provider.suggestedModels ?? []).map((id) => ({ id }));
  if (!provider.listsModels) {
    return NextResponse.json({ models: suggested, listed: false });
  }

  try {
    const st = await stForCurrentUser(userId);
    const res = await st.fetch("/api/backends/chat-completions/status", {
      method: "POST",
      body: buildStatusBody(conn),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const models = parseModels(data);
    // Fall back to suggestions if the live listing came back empty (bad key,
    // provider hiccup) — the switcher should never show an empty model list.
    if (models.length === 0) return NextResponse.json({ models: suggested, listed: false });
    return NextResponse.json({ models, listed: true });
  } catch (err) {
    logUpstreamError("connection/models", null, err);
    return NextResponse.json({ models: suggested, listed: false });
  }
}
