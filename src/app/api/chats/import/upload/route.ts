import { NextResponse } from "next/server";
import { uploadContext } from "@/lib/images/upload-context";
import { importCardFile, MAX_IMPORT_BYTES } from "@/lib/characters/import";
import { ageRestrictedResponse, getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { isMinor } from "@/lib/auth/demographics";
import { enforceTransferLimit } from "@/lib/chat/chat-transfer-rate";
import { publicErrorMessage } from "@/lib/inference/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;


export async function POST(req: Request) {
  // Open to every signed-in user: PNG/JSON cards are sanitized server-side
  // (image re-encoded, metadata rebuilt) before anything touches storage.
  // Zip/yaml formats bypass the sanitizer and remain admin-only.
  const session = await getSession();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // Stored-minor lockout — getSession route, so the 18+ invariant is applied
  // here explicitly (withUser does this for wrapped routes).
  if (isMinor(session.user)) return ageRestrictedResponse();
  const userId = session.user.id;
  // Unsafe-format import is an admin elevation; gate on 2FA-satisfied admin.
  const isAdmin = isActiveAdmin(session.user);
  // Every card import runs the platform-paid moderation screen (card-moderation.ts),
  // so this endpoint spends OUR money on demand — per-user + per-IP limited.
  const limited = await enforceTransferLimit(req, userId, "card_import");
  if (limited) return limited;
  let form: FormData;
  try {
    form = await req.formData();
  } catch (err) {
    const message = publicErrorMessage(err, "Invalid form data");
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: "Missing file field (expected name='file')" },
      { status: 400 }
    );
  }
  if (file.size === 0) {
    return NextResponse.json({ error: "File is empty" }, { status: 400 });
  }
  if (file.size > MAX_IMPORT_BYTES) {
    return NextResponse.json(
      { error: `File exceeds ${Math.round(MAX_IMPORT_BYTES / 1024 / 1024)} MB limit` },
      { status: 413 }
    );
  }

  const buffer = await file.arrayBuffer();
  const result = await importCardFile(userId, buffer, file.name, {
    allowUnsafeFormats: isAdmin,
    moderate: true,
    upload: { ...uploadContext(req, "card_import"), filename: file.name, mime: file.type || null },
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  // The lineage's humane URL ref — what the success panel's chat link emits, and
  // the only id this route hands out (§10 A2). `importCardFile` returns it, so
  // there is no row to re-read.
  return NextResponse.json({ fileName: result.fileName, ref: result.ref });
}
