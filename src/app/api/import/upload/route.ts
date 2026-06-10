import { NextResponse } from "next/server";
import { importCardFile } from "@/lib/import";
import { requireUserIdApi, requireAdminApi } from "@/lib/auth/current-user";
import { publicErrorMessage } from "@/lib/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BYTES = 25 * 1024 * 1024;

export async function POST(req: Request) {
  // Importing is admin-only.
  const denied = await requireAdminApi();
  if (denied) return denied;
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
  if (file.size > MAX_BYTES) {
    return NextResponse.json(
      { error: `File exceeds ${Math.round(MAX_BYTES / 1024 / 1024)} MB limit` },
      { status: 413 }
    );
  }

  const buffer = await file.arrayBuffer();
  const result = await importCardFile(userId, buffer, file.name);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  return NextResponse.json({
    fileName: result.fileName,
    characterId: result.characterId,
  });
}
