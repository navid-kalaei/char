import { NextResponse } from "next/server";
import { ageRestrictedResponse, getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { isMinor } from "@/lib/auth/demographics";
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
} from "@/lib/settings/settings";
import { AppSettingsSchema, ConnectionSchema } from "@/lib/settings/settings-schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// A settings save is a PARTIAL update — every top-level key optional, and the
// nested `connection` ALSO deep-partial (NOT the full ConnectionSchema, whose
// per-field `.default()`s would otherwise resurrect dropped fields and let a
// single changed knob silently reset the user's saved model/source/proxy via the
// merge in writeSettings). Unknown keys are stripped; a wrong-TYPED value 400s at
// the edge instead of throwing a 500 deep inside writeSettings' parseOrThrow.
const PutSchema = AppSettingsSchema.partial().extend({
  connection: ConnectionSchema.partial().optional(),
});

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
  // Stored-minor lockout: same 18+ invariant withUser applies (this route is a
  // getSession exception, so it must enforce it itself).
  if (isMinor(session.user)) return "minor" as const;
  return {
    userId: session.user.id,
    // Admin WRITE of instance settings happens on this getSession route (not
    // withAdmin), so use isActiveAdmin: an admin who hasn't enrolled in required
    // 2FA is treated as a normal user here and can't touch admin-only keys.
    isAdmin: isActiveAdmin(session.user),
  };
}

export async function GET() {
  const who = await requireUser();
  if (!who) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (who === "minor") return ageRestrictedResponse();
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
  if (who === "minor") return ageRestrictedResponse();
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
