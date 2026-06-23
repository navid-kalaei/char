import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { getPublicCatalog } from "@/lib/billing/char-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The browser-safe Char catalog: enabled + user-visible branded models with
 * their descriptions and per-1M prices. NEVER includes backends or credentials
 * (getPublicCatalog is the projection that strips them) — keys stay server-side.
 * The connection form renders these when the user picks the "char" provider.
 */
export async function GET() {
  try {
    await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json({ models: await getPublicCatalog() });
  } catch (err) {
    // A malformed YAML throws on load — surface "unavailable", not the parse error.
    console.warn("[char-models] catalog load failed:", err);
    return NextResponse.json({ models: [], error: "catalog_unavailable" }, { status: 200 });
  }
}
