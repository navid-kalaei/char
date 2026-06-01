import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import {
  readSettings,
  writeSettings,
  redactSettingsForClient,
  secretFlags,
  type AppSettings,
} from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const settings = await readSettings(userId);
  // Never ship write-only secrets (proxy password) to the browser.
  return NextResponse.json({
    settings: redactSettingsForClient(settings),
    secrets: secretFlags(settings),
  });
}

export async function PUT(req: Request) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let body: Partial<AppSettings>;
  try {
    body = (await req.json()) as Partial<AppSettings>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const settings = await writeSettings(userId, body);
  return NextResponse.json({
    settings: redactSettingsForClient(settings),
    secrets: secretFlags(settings),
  });
}
