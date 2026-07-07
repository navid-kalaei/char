import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { assertNever } from "@/lib/utils";
import {
  adminSetDefaultModel,
  adminSetModelEnabled,
  adminSetStructuredOutput,
  adminMoveModel,
  adminMoveBackend,
} from "@/lib/billing/char-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// One variant per structural edit — the discriminator carries exactly the fields
// that action needs, so the handler reads typed values (no String()/Number()
// coercion) and an unknown action or a missing/ill-typed field 400s at the edge.
const EditSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("setDefault"), modelId: z.string().min(1) }),
  z.object({ action: z.literal("setEnabled"), modelId: z.string().min(1), enabled: z.boolean() }),
  z.object({ action: z.literal("setStructured"), modelId: z.string().min(1), structuredOutput: z.boolean() }),
  z.object({ action: z.literal("moveModel"), modelId: z.string().min(1), dir: z.enum(["up", "down"]).default("down") }),
  z.object({
    action: z.literal("moveBackend"),
    modelId: z.string().min(1),
    index: z.number().int().min(0),
    dir: z.enum(["up", "down"]).default("down"),
  }),
]);

/**
 * Admin-only structural edits to data/char-models.yaml — set the default model,
 * enable/disable, toggle structured-output, reorder models, reorder a model's
 * failover backends. Each
 * re-validates, atomically rewrites the file, and hot-reloads, then returns the
 * fresh admin view. No restart. A bad edit returns 400 and never reaches disk.
 */
export const POST = withAdmin(async (req, _ctx, _userId) => {
  const parsed = await readJsonBody(req, EditSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;

  try {
    // Return the fresh view directly from each case — no pre-declared `view`
    // that a missing case could leave undefined. A new action variant that
    // isn't handled here fails to compile at `assertNever` (body narrows to
    // never only when every case is covered), never returns `undefined` to
    // the admin UI.
    switch (body.action) {
      case "setDefault":
        return NextResponse.json({ view: await adminSetDefaultModel(body.modelId) });
      case "setEnabled":
        return NextResponse.json({ view: await adminSetModelEnabled(body.modelId, body.enabled) });
      case "setStructured":
        return NextResponse.json({ view: await adminSetStructuredOutput(body.modelId, body.structuredOutput) });
      case "moveModel":
        return NextResponse.json({ view: await adminMoveModel(body.modelId, body.dir) });
      case "moveBackend":
        return NextResponse.json({ view: await adminMoveBackend(body.modelId, body.index, body.dir) });
      default:
        return assertNever(body);
    }
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Edit failed" },
      { status: 400 }
    );
  }
});
