import { NextResponse } from "next/server";
import { importCardFromUrl } from "@/lib/import";
import { getSession } from "@/lib/auth/current-user";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  // Open to every signed-in user — the downloaded card goes through the same
  // sanitizer as a direct upload (see lib/import.ts). Non-PNG/JSON formats
  // remain admin-only.
  const session = await getSession();
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const userId = session.user.id;
  const isAdmin = (session.user as { role?: string }).role === "admin";
  let body: { url?: string };
  try {
    body = (await req.json()) as { url?: string };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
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
  return NextResponse.json({
    fileName: result.fileName,
    characterId: result.characterId,
  });
}
