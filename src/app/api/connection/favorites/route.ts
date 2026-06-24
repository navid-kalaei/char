import { z } from "zod";
import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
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

  const parsed = await readJsonBody(
    req,
    z.object({ source: z.string().optional(), model: z.string().optional(), pinned: z.boolean().optional() })
  );
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;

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
