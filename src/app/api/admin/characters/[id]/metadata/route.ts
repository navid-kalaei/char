import { NextResponse } from "next/server";
import { getUserId, requireAdminApi } from "@/lib/auth/current-user";
import { editCharacterTags } from "@/lib/public-library";
import { publicErrorMessage } from "@/lib/upstream-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin-only character metadata edit. Currently scoped to tags (which is how
 * NSFW is marked — the reserved `nsfw` tag). The card id comes from the path;
 * the SOURCE account is always the calling admin's own (session-derived) — a
 * userId is never accepted from request input, preserving the isolation
 * invariant (see current-user.ts). editCharacterTags also syncs the published
 * Discover copy when one exists (see public-library.ts).
 */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const denied = await requireAdminApi();
  if (denied) return denied;
  const userId = await getUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  const tags = (body as { tags?: unknown })?.tags;
  if (!Array.isArray(tags) || !tags.every((t) => typeof t === "string")) {
    return NextResponse.json({ error: "Expected { tags: string[] }." }, { status: 400 });
  }

  try {
    const result = await editCharacterTags(userId, params.id, tags as string[]);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ ok: true, tags: result.tags });
  } catch (err) {
    const message = publicErrorMessage(err, "Could not update tags. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
