// Admin promo codes — list, generate (bulk auto or one custom), disable/enable.
// Custom-code policy (min length, the $5 grant ceiling for guessable codes)
// is enforced in promo-admin/promo-config, not here.

import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import {
  adminPromoErrorStatus,
  generateCodes,
  listCodes,
  setCodeDisabled,
} from "@/lib/billing/promo/promo-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GenerateSchema = z
  .object({
    count: z.number().int().min(1).max(1000).optional(),
    code: z.string().min(1).max(64).optional(),
    maxRedemptions: z.number().int().positive().nullable().optional(),
    expiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .refine((v) => (v.count === undefined) !== (v.code === undefined), {
    message: "exactly one of count or code is required",
  });

const DisableSchema = z.object({
  codeId: z.string().min(1),
  disabled: z.boolean(),
});

function campaignId(params: Record<string, string | string[]>): string | null {
  const id = params.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export const GET = withAdmin(async (_req, ctx) => {
  const id = campaignId(await ctx.params);
  if (!id) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json({ codes: await listCodes(id) });
});

export const POST = withAdmin(async (req, ctx, adminUserId) => {
  const id = campaignId(await ctx.params);
  if (!id) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const parsed = await readJsonBody(req, GenerateSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { count, code, maxRedemptions, expiresAt } = parsed.data;
  const result = await generateCodes(adminUserId, id, {
    ...(code !== undefined ? { code } : { count: count ?? 1 }),
    maxRedemptions: maxRedemptions ?? null,
    expiresAt: expiresAt ?? null,
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: adminPromoErrorStatus(result.error) }
    );
  }
  return NextResponse.json({ codes: result.codes }, { status: 201 });
});

export const PATCH = withAdmin(async (req, ctx, adminUserId) => {
  const id = campaignId(await ctx.params);
  if (!id) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const parsed = await readJsonBody(req, DisableSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const result = await setCodeDisabled(adminUserId, id, parsed.data.codeId, parsed.data.disabled);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: adminPromoErrorStatus(result.error) }
    );
  }
  return NextResponse.json({ ok: true });
});
