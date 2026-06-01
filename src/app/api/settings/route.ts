import { NextResponse } from "next/server";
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
  const settings = await readSettings();
  // Never ship write-only secrets (proxy password) to the browser.
  return NextResponse.json({
    settings: redactSettingsForClient(settings),
    secrets: secretFlags(settings),
  });
}

export async function PUT(req: Request) {
  let body: Partial<AppSettings>;
  try {
    body = (await req.json()) as Partial<AppSettings>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const settings = await writeSettings(body);
  return NextResponse.json({
    settings: redactSettingsForClient(settings),
    secrets: secretFlags(settings),
  });
}
