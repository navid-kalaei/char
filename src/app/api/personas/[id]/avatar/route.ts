// One persona's avatar bytes: GET reads, POST writes. The read used to live on
// `/api/personas/avatar/[id]` — a sibling path that made the same avatar two
// different resources (§10 A3). `[id]` is the persona's humane short ref, and
// the store scopes every read/write by userId, so a foreign ref is the same 404
// as an unknown one (A10).

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { PersonaError, readAvatar, saveAvatar } from "@/lib/personas/personas";
import { readValidatedImage } from "@/lib/image-validation";
import { MASTER_CONTENT_TYPE } from "@/lib/images/blobs";
import { imageMimeOf } from "@/lib/images/mime";
import { uploadContext } from "@/lib/images/upload-context";
import { enforceTransferLimit } from "@/lib/chat/chat-transfer-rate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 5 * 1024 * 1024;

export const GET = withUser(async (
  _req,
  { params }: { params: Promise<{ id: string }> },
  userId
) => {
  const buf = await readAvatar(userId, (await params).id);
  if (!buf) return new NextResponse("not found", { status: 404 });
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      // The type the stored bytes really are (an upload is re-encoded to the
      // WebP master; rows saved before 2026-10-27 are PNG) — WE name it and
      // forbid sniffing, as the sibling /api/avatars route does.
      "Content-Type": imageMimeOf(buf) ?? MASTER_CONTENT_TYPE,
      "X-Content-Type-Options": "nosniff",
      // The bytes for a given URL never change (saveAvatar bumps the ?v= query
      // on every upload), so the browser can hold this for a long time and skip
      // the re-download that the old "no-cache" forced on every navigation.
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
});

export const POST = withUser(async (
  req,
  { params }: { params: Promise<{ id: string }> },
  userId
) => {
  const { id } = await params;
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
  // Untrusted bytes in, a sharp decode each — per-user + per-IP limited BEFORE
  // the decode, so rejected garbage spends the budget too.
  const limited = await enforceTransferLimit(req, userId, "image_upload");
  if (limited) return limited;
  const valid = await readValidatedImage(file, MAX_BYTES, userId, uploadContext(req, "persona_avatar"));
  if (!valid.ok) {
    return NextResponse.json({ error: valid.message }, { status: valid.status });
  }
  try {
    const persona = await saveAvatar(userId, id, valid.bytes);
    return NextResponse.json({ persona });
  } catch (err) {
    if (err instanceof PersonaError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});
