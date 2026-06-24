import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import {
  adminSetDefaultModel,
  adminSetModelEnabled,
  adminMoveModel,
  adminMoveBackend,
  type AdminCatalogView,
} from "@/lib/billing/char-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EditSchema = z.record(z.unknown());

/**
 * Admin-only structural edits to data/char-models.yaml — set the default model,
 * enable/disable, reorder models, reorder a model's failover backends. Each
 * re-validates, atomically rewrites the file, and hot-reloads, then returns the
 * fresh admin view. No restart. A bad edit returns 400 and never reaches disk.
 */
export const POST = withAdmin(async (req, _ctx, _userId) => {
  const parsed = await readJsonBody(req, EditSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;

  const dir = body.dir === "up" ? "up" : "down";
  try {
    let view: AdminCatalogView;
    switch (body.action) {
      case "setDefault":
        view = await adminSetDefaultModel(String(body.modelId));
        break;
      case "setEnabled":
        view = await adminSetModelEnabled(String(body.modelId), Boolean(body.enabled));
        break;
      case "moveModel":
        view = await adminMoveModel(String(body.modelId), dir);
        break;
      case "moveBackend":
        view = await adminMoveBackend(String(body.modelId), Number(body.index), dir);
        break;
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
    return NextResponse.json({ view });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Edit failed" },
      { status: 400 }
    );
  }
});
