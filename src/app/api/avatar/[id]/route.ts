import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { fetchAvatarFromSt } from "@/lib/characters";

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
  const upstream = await fetchAvatarFromSt(userId, decodeURIComponent(params.id));
  if (!upstream) return new NextResponse("not found", { status: 404 });
  return new NextResponse(upstream.body, {
    headers: {
      "Content-Type": upstream.headers.get("content-type") ?? "image/png",
      // Cache for an hour; for the following day serve the stale copy instantly
      // while revalidating in the background, so a re-fetch never blocks paint.
      "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
    },
  });
}
