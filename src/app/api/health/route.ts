import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";

// Liveness/readiness probe for the container healthcheck (and ops tracing).
// Public + unauthenticated by design. 200 only when the app can reach Postgres;
// 503 otherwise so the orchestrator marks the container unhealthy instead of
// routing traffic to a process that can't serve.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await db.execute(sql`SELECT 1`);
    return NextResponse.json({ status: "ok", db: true });
  } catch (err) {
    return NextResponse.json(
      { status: "degraded", db: false, error: err instanceof Error ? err.message : "db unreachable" },
      { status: 503 }
    );
  }
}
