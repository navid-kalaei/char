import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { llmTaskSchema } from "@/lib/prompts/tasks";
import { declaredVariables, incompatiblePlaceholders } from "@/lib/prompts/admin-prompts";
import { runPlaygroundTest } from "@/lib/prompts/playground";
import { db } from "@/db/index";
import { generatedImage } from "@/db/schema";
import { getBlob, MASTER_CONTENT_TYPE } from "@/lib/images/blobs";
import { imageMimeOf, type ImageMime } from "@/lib/images/mime";
import { eq } from "drizzle-orm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Playground: run a DRAFT template+model against sample variables on the
// dedicated TEST credential — admin + 2FA (withAdmin), platform-paid, recorded
// as an llm_prompt_test_run (the activation gate's evidence). POST because a
// test run spends money and writes rows; the task is the path segment (§10 A1).

/** Decoded upload cap — well under the platform body ceiling (proxy buffering),
 *  and far above any generated image we would screen. */
const MAX_TEST_IMAGE_BYTES = 6 * 1024 * 1024;

const TestSchema = z.object({
  template: z.string().min(1).max(100_000),
  model: z.string().min(1),
  // Values arrive as strings (form fields); enum-typed vars parse from them.
  variables: z.record(z.string(), z.string()),
  // Multimodal input for the screens: a recent generated image by short ref, or
  // a direct upload (base64; magic-byte checked, media type derived from bytes).
  image: z
    .object({
      ref: z.string().min(1).max(64).optional(),
      base64: z
        .string()
        .max(Math.ceil((MAX_TEST_IMAGE_BYTES * 4) / 3) + 8)
        .optional(),
    })
    .optional(),
});

async function resolveTestImage(
  image: z.infer<typeof TestSchema>["image"],
): Promise<{ bytes: Uint8Array; mediaType: ImageMime } | { error: string } | null> {
  if (!image) return null;
  if (image.ref) {
    const [row] = await db
      .select({ hash: generatedImage.hash })
      .from(generatedImage)
      .where(eq(generatedImage.shortId, image.ref))
      .limit(1);
    if (!row) return { error: "Unknown image ref." };
    const bytes = await getBlob(row.hash);
    if (!bytes) return { error: "Image bytes are no longer stored." };
    // A stored master is WebP; label what the bytes are, never a fixed type.
    return { bytes, mediaType: imageMimeOf(bytes) ?? MASTER_CONTENT_TYPE };
  }
  if (image.base64) {
    let bytes: Buffer;
    try {
      bytes = Buffer.from(image.base64, "base64");
    } catch {
      return { error: "Image upload is not valid base64." };
    }
    if (bytes.length === 0 || bytes.length > MAX_TEST_IMAGE_BYTES)
      return { error: `Image upload must be 1 byte – ${MAX_TEST_IMAGE_BYTES / 1024 / 1024} MB.` };
    const mediaType = imageMimeOf(bytes);
    if (!mediaType) return { error: "Upload must be a PNG, JPEG, or WebP image." };
    return { bytes, mediaType };
  }
  return null;
}

type Ctx = { params: Promise<{ task: string }> };

export const POST = withAdmin(async (req, ctx: Ctx, userId) => {
  const task = llmTaskSchema.safeParse(decodeURIComponent((await ctx.params).task));
  if (!task.success) return NextResponse.json({ error: "Unknown task" }, { status: 400 });
  const parsed = await readJsonBody(req, TestSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;

  // R17 up front: an undeclared placeholder would render literally — surface it
  // as a clear editor error before any money is spent.
  const unknown = incompatiblePlaceholders(task.data, body.template);
  if (unknown.length) {
    return NextResponse.json(
      {
        error: `Template uses undeclared variable(s): ${unknown.map((u) => `{{${u}}}`).join(", ")}. Declared: ${declaredVariables(
          task.data,
        )
          .map((v) => v.key)
          .join(", ")}.`,
      },
      { status: 400 },
    );
  }

  const image = await resolveTestImage(body.image);
  if (image && "error" in image) return NextResponse.json({ error: image.error }, { status: 400 });

  const outcome = await runPlaygroundTest({
    task: task.data,
    template: body.template,
    model: body.model,
    variables: body.variables,
    image: image ?? undefined,
    adminUserId: userId,
  });
  if (!outcome.ok) {
    const status = outcome.code === "rate_limited" ? 429 : outcome.code === "no_test_key" ? 503 : 400;
    return NextResponse.json(
      { error: outcome.message, code: outcome.code, retryAfterSec: outcome.retryAfterSec },
      { status },
    );
  }
  return NextResponse.json({ result: outcome.result });
});
