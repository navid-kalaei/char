import { NextResponse } from "next/server";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { llmPrompt } from "@/db/schema";
import { LLM_TASKS } from "@/lib/prompts/tasks";
import { loadCharConfig } from "@/lib/billing/char-catalog";

// Liveness/readiness probe for the container healthcheck (and ops tracing).
// Public + unauthenticated by design. 200 only when the app can reach Postgres;
// 503 otherwise so the orchestrator marks the container unhealthy instead of
// routing traffic to a process that can't serve.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Baked in at image build (Dockerfile ARG GIT_SHA, exported by deploy.sh) —
// "what is this environment running?" is one curl. "dev" outside a deploy.
const version = process.env.GIT_SHA || "dev";

export async function GET() {
  try {
    await db.execute(sql`SELECT 1`);
    // Prompt-store completeness: task ids missing an active prompt (never template
    // text — this route is public). Doesn't flip health to 503 (the app still
    // serves everything else); the release smoke gates the deploy on it instead.
    const activeRows = await db
      .select({ task: llmPrompt.task, model: llmPrompt.model })
      .from(llmPrompt)
      .where(and(inArray(llmPrompt.task, [...LLM_TASKS]), eq(llmPrompt.active, true)));
    const haveActive = new Set(activeRows.map((r) => r.task));
    const missing = LLM_TASKS.filter((t) => !haveActive.has(t));

    // A task can have an active prompt whose pinned MODEL isn't in this
    // environment's catalog — a repin at /admin/prompts, or a managed catalog
    // that was never given a model a task depends on (the encrypted per-env
    // catalogs are edited separately from the code that pins them). The task
    // then fails at RUN time, per card, in production. Reported as task ids only
    // (this route is public); the release smoke gates the deploy on it, exactly
    // like `missing`. A BYOK-only deploy has no catalog at all — nothing to
    // resolve against, so nothing to report.
    let unresolved: string[] = [];
    const cfg = await loadCharConfig();
    if (cfg && cfg.catalog.length > 0) {
      const known = new Set(cfg.catalog.map((m) => m.id));
      unresolved = activeRows.filter((r) => !known.has(r.model)).map((r) => r.task);
    }
    return NextResponse.json({
      status: "ok",
      db: true,
      version,
      prompts: { missing, unresolved },
    });
  } catch (err) {
    return NextResponse.json(
      { status: "degraded", db: false, version, error: err instanceof Error ? err.message : "db unreachable" },
      { status: 503 }
    );
  }
}
