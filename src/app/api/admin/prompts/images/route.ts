import { NextResponse } from "next/server";
import { z } from "zod";
import { desc, ne } from "drizzle-orm";
import { withAdmin } from "@/lib/auth/current-user";
import { db } from "@/db/index";
import { generatedImage } from "@/db/schema";
import { recordRunsAccess } from "@/lib/prompts/admin-prompts";
import { imagePath } from "@/lib/images/urls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Playground image picker (image_screen tests): the most recent generated
// images platform-wide, with their prompts. This is a cross-user raw-content
// reveal (prompts are user-authored), so it is logged through the SAME R15
// access trail as the runs reveal — attributed to the image_screen task, whose
// playground is the only consumer. Refused images are excluded: their bytes
// are purged and could not be re-screened anyway.
const LIMIT_SCHEMA = z.coerce.number().int().min(1).max(50).catch(12);

export const GET = withAdmin(async (req, _ctx, userId) => {
  const limit = LIMIT_SCHEMA.parse(new URL(req.url).searchParams.get("limit") ?? undefined);
  const rows = await db
    .select({
      ref: generatedImage.shortId,
      prompt: generatedImage.prompt,
      hash: generatedImage.hash,
      createdAt: generatedImage.createdAt,
    })
    .from(generatedImage)
    .where(ne(generatedImage.screenVerdict, "refuse"))
    .orderBy(desc(generatedImage.createdAt))
    .limit(limit);
  await recordRunsAccess({ task: "image_screen", actorUserId: userId, runCount: rows.length });
  return NextResponse.json({
    images: rows.map((r) => ({
      ref: r.ref,
      prompt: r.prompt,
      previewUrl: imagePath(r.hash),
      createdAt: r.createdAt,
    })),
  });
});
