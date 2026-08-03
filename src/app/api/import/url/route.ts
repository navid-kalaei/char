import { NextResponse } from "next/server";
import { getLineage } from "@/lib/characters/character-store";
import { z } from "zod";
import { importCardFromUrl } from "@/lib/characters/import";
import { ageRestrictedResponse, getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { isMinor } from "@/lib/auth/demographics";
import { readJsonBody } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BodySchema = z.object({ url: z.string().optional() });

export async function POST(req: Request) {
  // Open to every signed-in user — the downloaded card goes through the same
  // sanitizer as a direct upload (see lib/import.ts). Non-PNG/JSON formats
  // remain admin-only.
  const session = await getSession();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // Stored-minor lockout — getSession route, so the 18+ invariant is applied
  // here explicitly (withUser does this for wrapped routes).
  if (isMinor(session.user)) return ageRestrictedResponse();
  const userId = session.user.id;
  // Unsafe-format import is an admin elevation; gate it on 2FA-satisfied admin
  // (isActiveAdmin) so an un-enrolled admin doesn't keep the elevated path.
  const isAdmin = isActiveAdmin(session.user);
  const parsed = await readJsonBody(req, BodySchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;
  const url = (body.url ?? "").trim();
  if (!url) {
    return NextResponse.json({ error: "url is required" }, { status: 400 });
  }
  try {
    new URL(url);
  } catch {
    return NextResponse.json({ error: "Not a valid URL" }, { status: 400 });
  }

  const result = await importCardFromUrl(userId, url, {
    allowUnsafeFormats: isAdmin,
    moderate: true,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  // The lineage's humane URL ref — what the success panel's chat link emits.
  const shortId = (await getLineage(userId, result.characterId))?.shortId ?? null;
  return NextResponse.json({
    fileName: result.fileName,
    characterId: result.characterId,
    shortId,
  });
}
