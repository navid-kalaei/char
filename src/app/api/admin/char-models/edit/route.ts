import { NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/auth/current-user";
import {
  adminSetDefaultModel,
  adminSetModelEnabled,
  adminMoveModel,
  adminMoveBackend,
  type AdminCatalogView,
} from "@/lib/billing/char-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin-only structural edits to data/char-models.yaml — set the default model,
 * enable/disable, reorder models, reorder a model's failover backends. Each
 * re-validates, atomically rewrites the file, and hot-reloads, then returns the
 * fresh admin view. No restart. A bad edit returns 400 and never reaches disk.
 */
export async function POST(req: Request) {
  const denied = await requireAdminApi();
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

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
}
