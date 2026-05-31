import { NextResponse } from "next/server";
import { fetchAvatarFromSt } from "@/lib/characters";

export async function GET(
  _req: Request,
  { params }: { params: { id: string } }
) {
  const upstream = await fetchAvatarFromSt(decodeURIComponent(params.id));
  if (!upstream) return new NextResponse("not found", { status: 404 });
  return new NextResponse(upstream.body, {
    headers: {
      "Content-Type": upstream.headers.get("content-type") ?? "image/png",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
