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
import { SettingsPatchSchema } from "@/lib/settings/settings-schema";
import { rejectedByokUrl } from "@/lib/connection/byok-urls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
  const parsed = await readJsonBody(req, SettingsPatchSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data as Partial<AppSettings>;
  // A BYOK base URL is a server-side fetch target: refuse a private/loopback host
  // HERE with a plain 400 (the inference seam re-checks before every call, but
  // its error surfaces mid-chat — the settings form is where the user can fix it).
  for (const c of [body.connection, ...(body.connectionProfiles ?? []).map((p) => p.connection)]) {
    if (!c) continue;
    const bad = await rejectedByokUrl(c);
    if (bad) return NextResponse.json({ error: bad.error, field: bad.field }, { status: 400 });
  }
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
