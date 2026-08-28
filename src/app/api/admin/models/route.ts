import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdmin } from "@/lib/auth/current-user";
import { readJsonBody } from "@/lib/validation";
import { assertNever } from "@/lib/utils";
import {
  adminSetDefaultModel,
  adminSetExtractionModel,
  adminSetSummaryModel,
  adminSetModelEnabled,
  adminSetStructuredOutput,
  adminMoveModel,
  adminMoveBackend,
  adminSetModelFields,
  adminAddModel,
  adminDeleteModel,
  adminUpsertBackend,
  adminDeleteBackend,
  adminUpsertCredential,
  adminDeleteCredential,
  TOKENIZER_IDS,
} from "@/lib/billing/char-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The catalog exports the same const tuple the loader validates against (and the
// `TokenizerId` union derives from), so the UI can't send a tokenizer the loader
// rejects — and a dropped id is a compile error here, not a silent omission.
const TokenizerEnum = z.enum(TOKENIZER_IDS);

// Per-model editable fields. `.optional()` = leave as-is; `.nullable()` (where
// present) = clear the field. Bounds mirror validateConfig (price ≥ 0, multiplier
// 1–10) so a bad value 400s at the edge before it ever reaches the write path.
// The inferred type is passed to adminSetModelFields UNCAST, so a drift from
// `ModelFieldsPatch` fails to compile instead of being papered over.
const ModelFieldsSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  inputPerMillion: z.number().min(0).optional(),
  outputPerMillion: z.number().min(0).optional(),
  contextWindow: z.number().int().positive().nullable().optional(),
  reasoning: z.boolean().optional(),
  reasoningReserveMultiplier: z.number().min(1).max(10).nullable().optional(),
  tokenizer: TokenizerEnum.nullable().optional(),
  showToUsers: z.boolean().optional(),
  structuredOutput: z.boolean().optional(),
  temperature: z.number().min(0).max(2).nullable().optional(),
  topP: z.number().min(0).max(1).nullable().optional(),
});

// One variant per structural edit — the discriminator carries exactly the fields
// that action needs, so the handler reads typed values (no String()/Number()
// coercion) and an unknown action or a missing/ill-typed field 400s at the edge.
const EditSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("setDefault"), modelId: z.string().min(1) }),
  z.object({ action: z.literal("setEnabled"), modelId: z.string().min(1), enabled: z.boolean() }),
  z.object({ action: z.literal("setStructured"), modelId: z.string().min(1), structuredOutput: z.boolean() }),
  // Phase 4 — dedicated memory-extraction model (catalog root). null clears the
  // pointer (extraction reuses the turn model). A non-null id must reference an
  // ENABLED model; validateConfig rejects otherwise.
  z.object({ action: z.literal("setExtraction"), modelId: z.string().min(1).nullable() }),
  // Audit S1 — dedicated rolling-summary model (catalog root). Same contract as
  // setExtraction: null clears the pointer (the summary reuses the turn model).
  z.object({ action: z.literal("setSummary"), modelId: z.string().min(1).nullable() }),
  z.object({ action: z.literal("moveModel"), modelId: z.string().min(1), dir: z.enum(["up", "down"]).default("down") }),
  z.object({
    action: z.literal("moveBackend"),
    modelId: z.string().min(1),
    index: z.number().int().min(0),
    dir: z.enum(["up", "down"]).default("down"),
  }),
  // Phase 2 — full field + model + backend editing.
  z.object({ action: z.literal("setFields"), modelId: z.string().min(1), fields: ModelFieldsSchema }),
  z.object({
    action: z.literal("addModel"),
    modelId: z.string().min(1),
    name: z.string().min(1),
    credential: z.string().min(1),
    backendModel: z.string().min(1),
  }),
  z.object({ action: z.literal("deleteModel"), modelId: z.string().min(1) }),
  z.object({
    action: z.literal("upsertBackend"),
    modelId: z.string().min(1),
    // null = append a new backend; ≥ 0 = replace the backend at that index.
    index: z.number().int().min(0).nullable(),
    credential: z.string().min(1),
    model: z.string().min(1),
    costIn: z.number().min(0).nullable().optional(),
    costOut: z.number().min(0).nullable().optional(),
  }),
  z.object({ action: z.literal("deleteBackend"), modelId: z.string().min(1), index: z.number().int().min(0) }),
  // Phase 3 — credential editing. apiKey/proxyPassword are WRITE-ONLY: a blank/
  // omitted value RETAINS the current secret on an existing credential (never
  // pre-filled). Provider validity (known + API-key slot) is enforced server-side
  // by validateConfig, which 400s a bad one. Secrets stay encrypted at rest.
  z.object({
    action: z.literal("upsertCredential"),
    name: z.string().min(1),
    provider: z.string().min(1),
    apiKey: z.string().optional(),
    reverseProxy: z.string().optional(),
    proxyPassword: z.string().optional(),
  }),
  z.object({ action: z.literal("deleteCredential"), name: z.string().min(1) }),
]);

/**
 * Admin-only structural edits to the managed catalog (Postgres source of truth).
 * Set default / enable / structured-output / reorder, plus Phase 2: edit any model
 * field, add/remove models, add/replace/remove failover backends. Each re-validates
 * and atomically writes the DB doc (cross-process advisory lock) then hot-reloads,
 * returning the fresh admin view. No restart. A bad edit returns 400 and never lands.
 */
// PATCH, not POST: every action here MODIFIES the existing catalog — the verb
// used to live in the path (`/api/admin/char-models/edit`), which §10 A5 rules
// out, and a collection POST would read as "create a catalog".
export const PATCH = withAdmin(async (req, _ctx, _userId) => {
  const parsed = await readJsonBody(req, EditSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const body = parsed.data;

  try {
    // Return the fresh view directly from each case — a new action variant that
    // isn't handled here fails to compile at `assertNever` (body narrows to never
    // only when every case is covered), never returns `undefined` to the admin UI.
    switch (body.action) {
      case "setDefault":
        return NextResponse.json({ view: await adminSetDefaultModel(body.modelId) });
      case "setEnabled":
        return NextResponse.json({ view: await adminSetModelEnabled(body.modelId, body.enabled) });
      case "setStructured":
        return NextResponse.json({ view: await adminSetStructuredOutput(body.modelId, body.structuredOutput) });
      case "setExtraction":
        return NextResponse.json({ view: await adminSetExtractionModel(body.modelId) });
      case "setSummary":
        return NextResponse.json({ view: await adminSetSummaryModel(body.modelId) });
      case "moveModel":
        return NextResponse.json({ view: await adminMoveModel(body.modelId, body.dir) });
      case "moveBackend":
        return NextResponse.json({ view: await adminMoveBackend(body.modelId, body.index, body.dir) });
      case "setFields":
        return NextResponse.json({ view: await adminSetModelFields(body.modelId, body.fields) });
      case "addModel":
        return NextResponse.json({
          view: await adminAddModel({
            id: body.modelId,
            name: body.name,
            credential: body.credential,
            backendModel: body.backendModel,
          }),
        });
      case "deleteModel":
        return NextResponse.json({ view: await adminDeleteModel(body.modelId) });
      case "upsertBackend":
        return NextResponse.json({
          view: await adminUpsertBackend(body.modelId, body.index, {
            credential: body.credential,
            model: body.model,
            costIn: body.costIn ?? null,
            costOut: body.costOut ?? null,
          }),
        });
      case "deleteBackend":
        return NextResponse.json({ view: await adminDeleteBackend(body.modelId, body.index) });
      case "upsertCredential":
        return NextResponse.json({
          view: await adminUpsertCredential({
            name: body.name,
            provider: body.provider,
            apiKey: body.apiKey,
            reverseProxy: body.reverseProxy,
            proxyPassword: body.proxyPassword,
          }),
        });
      case "deleteCredential":
        return NextResponse.json({ view: await adminDeleteCredential(body.name) });
      default:
        return assertNever(body);
    }
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Edit failed" },
      { status: 400 }
    );
  }
});
