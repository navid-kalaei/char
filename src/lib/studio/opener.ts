// The studio's first-run lore-hook opener (docs/architecture/studio.md,
// slice 5 — Polish): ONE assistant-written line generated the first time a
// session's thread is empty, persisted on the session row so it only ever
// generates once. Deliberately NOT runTask — like image_screen/publish_screen
// (src/lib/images/screen.ts) this is platform-paid, never metered to the
// user, called directly via renderTemplate + structuredGenerateWithModel.
// MUST NEVER THROW: the empty thread is never allowed to block on this — any
// failure returns null and the client keeps its own deterministic fallback.

import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db/index";
import { studioSession, studioTurn } from "@/db/schema/studio";
import { getActivePrompt } from "@/lib/prompts/prompt-store";
import { renderTemplate } from "@/lib/prompts/task-executor";
import { TASK_DEFS, studioOpenerResultSchema } from "@/lib/prompts/tasks";
import { loadCharConfig, resolveCatalogModel, getCredentialFrom } from "@/lib/billing/char-catalog";
import { buildModel, structuredGenerateWithModel } from "@/lib/inference/provider";
import { isFakeInferenceEnabled, resolveFakeConfig } from "@/lib/billing/fake-inference";
import { recordInternalTaskUsage } from "@/lib/billing/usage-log";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { traceGeneration } from "@/lib/prompts/platform";
import { getCharacterById } from "@/lib/characters/characters";
import { reportError } from "@/lib/report-error";
import type { StudioSessionRow } from "@/lib/studio/sessions";
import type { ModelMessage } from "ai";

const OPENER_TIMEOUT_MS = 20_000;

/** Dev/test-only forced-failure marker (mirrors screen.ts's FAKE_SCREEN_ERROR) —
 *  lets a booted test server exercise the "opener generation failed" fallback
 *  path without a real provider outage. Inert in production (gated on
 *  isFakeInferenceEnabled()). */
const FAKE_OPENER_ERROR_MARKER = "FAKE_OPENER_ERROR";

/** Generate the opener line, or null on ANY failure (missing model, provider
 *  error, empty/invalid output) — swallowed, never throws. */
async function generateStudioOpenerText(
  userId: string,
  name: string,
  description: string,
  sessionId: string,
): Promise<string | null> {
  try {
    const active = await getActivePrompt("studio_opener");
    const def = TASK_DEFS.studio_opener;
    const vars = def.variables.safeParse({ name, description });
    if (!vars.success) return null;

    if (isFakeInferenceEnabled()) {
      console.warn("⚠ FAKE STUDIO OPENER ACTIVE — no model call.");
      if (description.includes(FAKE_OPENER_ERROR_MARKER)) return null;
      const cfg = resolveFakeConfig();
      recordInternalTaskUsage({
        kind: "task",
        userId,
        model: active.model,
        realModel: active.model,
        task: "studio_opener",
        promptTokens: cfg.noUsage ? 0 : cfg.promptTokens,
        completionTokens: cfg.noUsage ? 0 : cfg.completionTokens,
        hasProviderUsage: !cfg.noUsage,
        costUsd: cfg.noUsage ? null : cfg.costUsd,
      });
      // Fake branch traces too (input "" — no prompt was rendered), so the
      // FakePlatform can assert the wiring at zero spend.
      traceGeneration({
        private: false,
        userId,
        task: "studio_opener",
        model: active.model,
        input: "",
        output: `I can already picture ${name} here — where should we start?`,
        sessionId: `studio:${sessionId}`,
        promptId: active.id,
        promptVersion: active.version,
        variant: active.variant,
      });
      return `I can already picture ${name} here — where should we start?`;
    }

    const model = await resolveCatalogModel(active.model);
    if (!model) return null;
    const cfg = await loadCharConfig();
    if (!cfg) return null;
    const primary = model.backends[0];
    if (!primary) return null;
    const cred = getCredentialFrom(cfg, primary.credential);

    const rendered = renderTemplate(active.template, vars.data as Record<string, unknown>, def, model);
    const messages: ModelMessage[] = [
      { role: "system", content: rendered.system },
      { role: "user", content: rendered.user },
    ];
    const languageModel = buildModel(
      cred.provider,
      primary.model,
      cred.apiKey,
      { reverse_proxy: cred.reverseProxy, proxy_password: cred.proxyPassword },
      // catalog credential → P5 routing pin; backend-scoped prefs override it
      { managed: true, routing: primary.routing },
    );
    const result = await structuredGenerateWithModel(languageModel, {
      messages,
      schema: studioOpenerResultSchema,
      schemaName: "studio_opener_hook",
      schemaDescription: "One first-run hook line inviting an image of this character.",
      maxOutputTokens: def.outputTokenCap,
      // The registry owns every task's sampling (audit F2) — same 0.8 this line
      // used to spell out, now with one owner instead of two.
      temperature: def.temperature,
      signal: AbortSignal.timeout(OPENER_TIMEOUT_MS),
    });
    recordInternalTaskUsage({
      kind: "task",
      userId,
      model: model.id,
      realModel: primary.model,
      task: "studio_opener",
      credential: primary.credential,
      backendCost: primary.cost ?? null,
      promptTokens: result.promptTokens,
      completionTokens: result.completionTokens,
      hasProviderUsage: result.hasProviderUsage,
      costUsd: result.costUsd,
      durationMs: result.durationMs,
    });
    traceGeneration({
      private: false,
      userId,
      task: "studio_opener",
      model: model.id,
      input: `${rendered.system}\n\n${rendered.user}`,
      output: result.object?.reply ?? null,
      sessionId: `studio:${sessionId}`,
      promptId: active.id,
      promptVersion: active.version,
      variant: active.variant,
      costMicro: result.costUsd != null ? Math.round(result.costUsd * MICRO_PER_USD) : null,
      durationMs: result.durationMs,
      metadata: { servedModel: primary.model },
    });
    return result.object?.reply ?? null;
  } catch (err) {
    reportError("studio.opener/generate", err, { userId });
    return null;
  }
}

/**
 * Ensure a session's opener is generated (idempotent — a second call is a
 * no-op that just returns what's already there). Returns null when there is
 * nothing to show: already-started conversation, unresolvable character, or
 * any generation failure — the caller/client keeps the deterministic
 * fallback either way.
 */
export async function ensureStudioOpener(
  userId: string,
  session: StudioSessionRow,
): Promise<string | null> {
  if (session.openerText) return session.openerText;

  // A race — the user sent something before this fired — means the empty-
  // thread hook no longer applies; nothing to backfill.
  const [hasTurn] = await db
    .select({ id: studioTurn.id })
    .from(studioTurn)
    .where(eq(studioTurn.sessionId, session.id))
    .limit(1);
  if (hasTurn) return null;

  const character = await getCharacterById(userId, session.characterLineageId);
  if (!character) return null;

  const text = await generateStudioOpenerText(userId, character.name, character.description, session.id);
  if (!text) return null;

  // Only persist on SUCCESS — a failure leaves the column null so the next
  // visit retries, rather than permanently locking in "no opener".
  await db
    .update(studioSession)
    .set({ openerText: text })
    .where(
      and(
        eq(studioSession.userId, userId),
        eq(studioSession.id, session.id),
        isNull(studioSession.openerText),
      ),
    );
  return text;
}
