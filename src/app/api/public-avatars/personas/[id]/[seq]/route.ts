import { NextResponse } from "next/server";
import { readPublishedPersonaAvatar } from "@/lib/community/published-personas";
import { MASTER_CONTENT_TYPE } from "@/lib/images/blobs";
import { imageMimeOf } from "@/lib/images/mime";

// Published-persona version avatars (community §3.4) — public like the sibling
// character route: the bytes are a frozen copy on the version row, reachable
// logged-out (the /p page and OG scrapers). Self-authorizing per row inside
// readPublishedPersonaAvatar: unknown id/seq, avatar-less version, and
// MODERATION-removed personas are the same 404 (author tombstones keep serving —
// pinned snapshots in published chats must keep rendering, §3.4/§5).
export async function GET(
  _req: Request,
  props: { params: Promise<{ id: string; seq: string }> },
) {
  const params = await props.params;
  // The seq is a small positive integer or the request is garbage.
  const seq = /^\d{1,6}$/.test(params.seq) ? Number(params.seq) : NaN;
  const bytes = Number.isNaN(seq) ? null : await readPublishedPersonaAvatar(params.id, seq);
  if (!bytes) return new NextResponse("not found", { status: 404 });
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      // The type the frozen bytes really are (WebP master, or PNG for a row
      // saved before 2026-10-27) — WE name it and forbid sniffing (see /api/avatars).
      "Content-Type": imageMimeOf(bytes) ?? MASTER_CONTENT_TYPE,
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      // Version rows are immutable, but a moderation removal must be able to
      // fall out of caches — the bounded ~24 h TTL is the §3.3 backstop.
      "Cache-Control": "public, max-age=86400",
    },
  });
}
