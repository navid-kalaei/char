import { NextResponse } from "next/server";
import { AVATAR_SIZE_PARAM } from "@/lib/api-urls";
import { fetchPublicAvatar } from "@/lib/characters/public-library";
import { lengthHeader } from "@/lib/characters/characters";
import { parseAvatarSize } from "@/lib/images/blobs";

// Public character avatars: served for cards that are LIVE in the Discover catalog,
// with NO auth — logged-out visitors must see the public grid's portraits. The id
// is the content-addressed cardId; fetchPublicAvatar gates on the card being
// published (catalog, not request-derived), so this can't read a private library.
// `?s=160|400` picks a WebP derivative, else the PNG master (see /api/avatars);
// the gate is the same at every size.
export async function GET(req: Request, props: { params: Promise<{ cardId: string }> }) {
  const params = await props.params;
  const size = parseAvatarSize(new URL(req.url).searchParams.get(AVATAR_SIZE_PARAM));
  const avatar = await fetchPublicAvatar(decodeURIComponent(params.cardId), size);
  if (!avatar) return new NextResponse("not found", { status: 404 });
  return new NextResponse(avatar.stream, {
    headers: {
      // The type of the object actually served (PNG master or WebP derivative),
      // and no sniffing (see /api/avatars).
      "Content-Type": avatar.contentType,
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
      ...lengthHeader(avatar),
      // BOUNDED, never immutable (unlike /api/avatars): fetchPublicAvatar
      // re-checks isCardPublished on every request, and this day TTL (the same
      // as /img's public branch, community §3.3) is what makes an un-publish or
      // moderation removal fall out of browser + edge caches. The removal
      // cascade purges only /img/ URLs (published-images.ts), never this route,
      // so an `immutable` here would pin a removed avatar at the edge. The same
      // day bounds a master served under a `?s=` URL before the backfill.
      "Cache-Control": "public, max-age=86400",
    },
  });
}
