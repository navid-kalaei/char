import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { readAvatar } from "@/lib/personas";

export const runtime = "nodejs";

export async function GET(
  _req: Request,
  { params }: { params: { id: string } }
) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const buf = await readAvatar(userId, params.id);
  if (!buf) return new NextResponse("not found", { status: 404 });
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "Content-Type": "image/png",
      // The bytes for a given URL never change (saveAvatar bumps the ?v= query
      // on every upload), so the browser can hold this for a long time and skip
      // the re-download that the old "no-cache" forced on every navigation.
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
