// GET /api/tasks/entitlement — the wand's entitlement probe (U3). Managed users
// get the ENABLED wand (zero balance is discovered on click → the top-up state,
// not disabled here); BYOK users get the DISABLED wand + upgrade tooltip. Only
// the managed-vs-BYOK split is exposed — balance is intentionally NOT read here
// (a $0 managed user keeps an enabled wand). This is UX only; the executor is
// the security gate.
//
// It lived on `GET /api/tasks/generate` until the §10 cutover, where renaming
// that file to `/generations` would have made this read as "list my
// generations" while answering `{managed}` — so the probe got its own noun.

import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { isManagedSource } from "@/lib/connection/providers";
import { readEffectiveSettings } from "@/lib/settings/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withUser(async (_req, _ctx, userId) => {
  const settings = await readEffectiveSettings(userId);
  return NextResponse.json({ managed: isManagedSource(settings.connection.source) });
});
