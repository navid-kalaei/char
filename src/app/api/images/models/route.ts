// The image-model roster — what the generation UI can offer.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { getPublicImageCatalog } from "@/lib/images/image-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The studio page server-renders this roster, but the inline avatar modal is
 * mounted from client-side flows (slices 3 and 5) and needs it at open time.
 *
 * It was `GET /api/images/generate`, sharing a path with the POST that actually
 * generates. §12 sent it to `/api/images/entitlement` on the assumption it was an
 * entitlement probe like `GET /api/tasks/entitlement` — it is NOT: it returns the
 * model catalog, not a yes/no about the caller. So it takes the name of what it
 * answers, mirroring `/api/models` (the char-model catalog).
 *
 * Only the public projection ever serializes — no provider, checkpoint or render
 * params (image-generator.md §2). A transport failure is the CLIENT's to
 * distinguish from an empty roster (rule 13); this route never turns one into
 * the other.
 */
export const GET = withUser(async () => {
  return NextResponse.json({ models: await getPublicImageCatalog() });
});
