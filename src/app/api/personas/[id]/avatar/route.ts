import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { publicErrorMessage } from "@/lib/upstream-error";
import { PersonaError, saveAvatar } from "@/lib/personas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 5 * 1024 * 1024;

// Magic-byte allowlist matching the form's accept list (PNG / JPEG / WebP).
// Client MIME types are attacker-controlled; checking the actual bytes keeps
// arbitrary files from being stored and served from our origin as images.
function looksLikeImage(b: Uint8Array): boolean {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true; // PNG
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true; // JPEG
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && // RIFF
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 // WEBP
  )
    return true;
  return false;
}

export async function POST(
  req: Request,
  { params }: { params: { id: string } }
) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch (err) {
    return NextResponse.json(
      { error: publicErrorMessage(err, "Invalid form data") },
      { status: 400 }
    );
  }
  const file = form.get("avatar");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Missing avatar field" }, { status: 400 });
  }
  if (file.size === 0) {
    return NextResponse.json({ error: "File is empty" }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "Avatar exceeds 5 MB" }, { status: 413 });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!looksLikeImage(bytes)) {
    return NextResponse.json(
      { error: "Avatar must be a PNG, JPEG, or WebP image" },
      { status: 415 }
    );
  }
  try {
    const persona = await saveAvatar(userId, params.id, bytes);
    return NextResponse.json({ persona });
  } catch (err) {
    if (err instanceof PersonaError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
}
