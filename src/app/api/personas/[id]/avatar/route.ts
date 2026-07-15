import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { PersonaError, saveAvatar } from "@/lib/personas/personas";
import { readValidatedImage } from "@/lib/image-validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 5 * 1024 * 1024;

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
  const valid = await readValidatedImage(file, MAX_BYTES);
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
