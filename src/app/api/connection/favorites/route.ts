import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { getProvider } from "@/lib/providers";
import { readSettings, writeSettings, toggleFavoriteModel } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Pin / unpin a (source, model) pair in the chat-header model picker.
// Body: { source, model, pinned } — pinned:true adds it, false removes it.
// Favorites are a per-user convenience list (no secrets), kept in settings.json.
export async function POST(req: Request) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { source?: string; model?: string; pinned?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const source = typeof body.source === "string" ? body.source.trim() : "";
  const model = typeof body.model === "string" ? body.model.trim() : "";
  if (!source || !model || !getProvider(source)) {
    return NextResponse.json({ error: "Provide a valid source and model" }, { status: 400 });
  }

  const settings = await readSettings(userId);
  const favoriteModels = toggleFavoriteModel(
    settings.favoriteModels,
    { source, model },
    Boolean(body.pinned)
  );
  const next = await writeSettings(userId, { favoriteModels });
  return NextResponse.json({ favoriteModels: next.favoriteModels });
}
