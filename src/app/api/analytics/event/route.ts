import { NextResponse } from "next/server";
import { z } from "zod";
import { withUser } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { recordEvent, CLIENT_EVENTS } from "@/lib/analytics/analytics-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EventSchema = z.object({ name: z.unknown(), path: z.unknown(), props: z.unknown() });

/**
 * Client behavioral-event sink. The userId is taken from the verified session
 * (withUser) — never the body — so events can't be attributed to another user.
 * Only allowlisted client event names are accepted; props are size-capped in
 * recordEvent. Always 204 (best-effort; the client never blocks on this).
 */
export const POST = withUser(async (req, _ctx, userId) => {
  const parsed = await readJsonBody(req, EventSchema);
  if (!parsed.ok) return new NextResponse(null, { status: 204 });
  const body = parsed.data;
  const name = typeof body.name === "string" ? body.name : "";
  if (!CLIENT_EVENTS.has(name)) {
    return new NextResponse(null, { status: 204 });
  }
  const path = typeof body.path === "string" ? body.path : null;
  const props =
    body.props && typeof body.props === "object" && !Array.isArray(body.props)
      ? (body.props as Record<string, unknown>)
      : null;
  void recordEvent({ userId, name, path, props });
  return new NextResponse(null, { status: 204 });
});
