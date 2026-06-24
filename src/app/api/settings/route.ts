import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import {
  ADMIN_SETTING_KEYS,
  readAdminSettings,
  readSettings,
  writeAdminSettings,
  writeSettings,
  redactAdminFieldsForUser,
  redactSettingsForClient,
  secretFlags,
  type AppSettings,
} from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PutSchema = z.record(z.unknown());

/**
 * Per-user settings, with the admin-only keys split out to the instance-wide
 * config. The role comes from the verified session — clients never name a
 * userId, and a non-admin body simply has its admin keys dropped (they would
 * be overridden at read time anyway; this keeps them from even landing in the
 * per-user file).
 */
async function requireUser() {
  const session = await getSession();
  if (!session?.user) return null;
  return {
    userId: session.user.id,
    isAdmin: (session.user as { role?: string }).role === "admin",
  };
}

export async function GET() {
  const who = await requireUser();
  if (!who) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const [user, admin] = await Promise.all([readSettings(who.userId), readAdminSettings()]);
  const effective = redactSettingsForClient({ ...user, ...admin });
  return NextResponse.json({
    settings: who.isAdmin ? effective : redactAdminFieldsForUser(effective),
    secrets: secretFlags(user),
  });
}

export async function PUT(req: Request) {
  const who = await requireUser();
  if (!who) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = await readJsonBody(req, PutSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data as Partial<AppSettings>;
  // Admin-only keys never enter the per-user file; admins route them to the
  // instance-wide config instead.
  const personal: Partial<AppSettings> = { ...body };
  for (const key of ADMIN_SETTING_KEYS) delete personal[key];
  const [user, admin] = await Promise.all([
    writeSettings(who.userId, personal),
    who.isAdmin ? writeAdminSettings(body) : readAdminSettings(),
  ]);
  const effective = redactSettingsForClient({ ...user, ...admin });
  return NextResponse.json({
    settings: who.isAdmin ? effective : redactAdminFieldsForUser(effective),
    secrets: secretFlags(user),
  });
}
