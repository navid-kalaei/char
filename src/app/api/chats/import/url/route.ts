import { NextResponse } from "next/server";
import { uploadContext } from "@/lib/images/upload-context";
import { z } from "zod";
import { importCardFromUrl } from "@/lib/characters/import";
import { ageRestrictedResponse, getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { isMinor } from "@/lib/auth/demographics";
import { enforceTransferLimit } from "@/lib/chat/chat-transfer-rate";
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
  // Every card import runs the platform-paid moderation screen (card-moderation.ts),
  // so this endpoint spends OUR money on demand — per-user + per-IP limited.
  const limited = await enforceTransferLimit(req, userId, "card_import");
  if (limited) return limited;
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
    upload: uploadContext(req, "card_import_url"),
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  // The lineage's humane URL ref — what the success panel's chat link emits, and
  // the only id this route hands out (§10 A2). `importCardFile` returns it, so
  // there is no row to re-read.
  return NextResponse.json({ fileName: result.fileName, ref: result.ref });
}
