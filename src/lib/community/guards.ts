import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/current-user";

/**
 * §9 anti-abuse gate: every community mutation that feeds the ranking currency
 * or the report queue — publish, comment, react, fork, report — requires a
 * verified email (favorites and browsing don't). One helper so the 3b/4/5
 * mounts can't drift on the status code or copy.
 *
 * Returns the 403 to send, or null to proceed. Call INSIDE a withUser handler
 * (the session cookie is already verified; this reads the cached session).
 */
export async function emailVerifiedGate(): Promise<NextResponse | null> {
  const session = await getSession();
  if (session?.user?.emailVerified) return null;
  return NextResponse.json(
    {
      error: "Verify your email address to publish to the community.",
      code: "email_unverified",
    },
    { status: 403 },
  );
}
