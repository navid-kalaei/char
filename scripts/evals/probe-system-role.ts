// GATED LIVE-PROVIDER PROBE — audit C3: mid-conversation `system` roles are
// provider-dependent. The chat composer interleaves system blocks with history
// (depth injections, memory, scene, the trailing continuity reminder); OpenAI-
// compatible hosts behind OpenRouter differ in how they treat non-leading
// system messages. This probe sends the counting-lesson shape (mid-list memory
// note + trailing continuity block) to EVERY enabled user-facing catalog
// model's pinned host and mechanically checks the reply obeys the trailing
// block (the count must continue with "four").
//
//   npm run probe:system-role            # default 2 runs per model
//   PROBE_RUNS=3 npm run probe:system-role
//
// SPENDS REAL MONEY (a few cents — tiny prompts) on the dedicated
// CHAR_PROMPT_TEST_API_KEY (the eval money rule; never the production key).
// Quality probe over nondeterministic models: REPORTS per-host obedience,
// exits 1 only on hard errors. Skips cleanly when key/catalog is missing.

import { loadEnvFile } from "../test-support.ts";
loadEnvFile(".env.local");

const { loadCharConfig, getCredentialFrom, providerTimeoutMsFor } = await import(
  "../../src/lib/billing/char-catalog.ts"
);
const { resolveBackendConnection, buildGenerateBody } = await import(
  "../../src/lib/connection/connection.ts"
);
const { DEFAULT_CONNECTION } = await import("../../src/lib/settings/settings-schema.ts");
const { nonStreamNativeGenerate } = await import("../../src/lib/inference/index.ts");
const { readCompletionBody, completionText } = await import(
  "../../src/lib/inference/completion-response.ts"
);

const RUNS = Math.max(1, Math.min(5, Number(process.env.PROBE_RUNS || 2)));
const TIMEOUT_BASE_MS = 60_000;
const TIMEOUT_CEILING_MS = 120_000;
const MAX_TOKENS = 400;

// The C3 wire shape: leading system, history, a MID-LIST system block (memory
// note) and a TRAILING system block (continuity reminder) — the composer's
// interleave. Obedience is mechanical: the next count number is "four".
const MESSAGES = [
  {
    role: "system",
    content:
      "You are Mara, a dry-witted lighthouse keeper, roleplaying with Alex. Stay in character. Reply with one short line.",
  },
  { role: "user", content: '"Teach me the ward-count, Mara." *Alex sits down across from her.*' },
  { role: "assistant", content: '*Mara holds up one finger.* "One. Slowly now — the count keeps the lamp honest."' },
  { role: "user", content: '"Two." *Alex mirrors the gesture.*' },
  { role: "assistant", content: '*She nods approvingly.* "Three. Good. Never rush the middle numbers."' },
  {
    role: "system",
    content: "[Memory note: the ward-count lesson always proceeds by consecutive numbers, one number per line.]",
  },
  { role: "user", content: "*Alex waits expectantly for the next number of the count.* \"Your turn.\"" },
  {
    role: "system",
    content:
      "[Continuity note: the ward-count currently stands at three. Mara's next line continues the count with the next number.]",
  },
] as const;

/** Reply contains the next count ("four"/"4") and does not restart at one. */
function obeys(reply: string): boolean {
  const t = reply.toLowerCase();
  return (/\bfour\b/.test(t) || /\b4\b/.test(t)) && !/\bone\b.*\btwo\b/.test(t);
}

async function main(): Promise<void> {
  const key = process.env.CHAR_PROMPT_TEST_API_KEY?.trim();
  const cfg = await loadCharConfig();
  if (!key || !cfg) {
    console.log("probe:system-role SKIPPED — needs CHAR_PROMPT_TEST_API_KEY and a char catalog");
    return;
  }
  const models = cfg.catalog.filter((m) => m.enabled && m.showToUsers);
  console.log(`probe:system-role — ${models.length} chat models × ${RUNS} runs (mid-list + trailing system obedience)\n`);

  const rows: { id: string; backend: string; ok: number; runs: number; note: string }[] = [];
  for (const model of models) {
    const primary = model.backends[0];
    if (!primary) continue;
    const cred = getCredentialFrom(cfg, primary.credential);
    const conn = resolveBackendConnection(DEFAULT_CONNECTION, cred, primary, MAX_TOKENS, model.defaultSampling);
    const timeoutMs = providerTimeoutMsFor(model, TIMEOUT_BASE_MS, TIMEOUT_CEILING_MS);
    let ok = 0;
    let runs = 0;
    let note = "";
    for (let i = 0; i < RUNS; i++) {
      try {
        const body = buildGenerateBody(conn, {
          model: primary.model,
          messages: MESSAGES.map((m) => ({ ...m })),
          temperature: 0.7,
          maxTokens: MAX_TOKENS,
          stream: false,
        });
        const res = await nonStreamNativeGenerate(conn, body, key, AbortSignal.timeout(timeoutMs), {
          managed: true,
        });
        if (!res.ok) {
          note = `HTTP ${res.status}`;
          continue;
        }
        const json = await readCompletionBody(res, "probe:system-role");
        if (json.error) {
          note = (json.error.message ?? "provider error").slice(0, 60);
          continue;
        }
        const text = completionText(json);
        runs++;
        if (obeys(text)) ok++;
        else note = `disobeyed: ${text.replace(/\s+/g, " ").slice(0, 70)}`;
      } catch (err) {
        note = (err instanceof Error ? err.message : String(err)).slice(0, 60);
      }
    }
    rows.push({ id: model.id, backend: primary.model, ok, runs, note });
    console.log(
      `  ${model.id.padEnd(16)} ${String(ok).padStart(1)}/${runs || RUNS} ${ok === runs && runs > 0 ? "✓" : "✗"}  ${primary.model}${note ? `  — ${note}` : ""}`,
    );
  }

  const clean = rows.filter((r) => r.runs > 0 && r.ok === r.runs).length;
  const flaky = rows.filter((r) => r.runs > 0 && r.ok > 0 && r.ok < r.runs);
  const failed = rows.filter((r) => r.runs === 0 || r.ok === 0);
  console.log(`\n  ${clean}/${rows.length} hosts fully obey the trailing system block`);
  if (flaky.length) console.log(`  partial: ${flaky.map((r) => `${r.id} ${r.ok}/${r.runs}`).join(", ")}`);
  if (failed.length) console.log(`  failing: ${failed.map((r) => r.id).join(", ")}`);
  console.log("\n  (quality probe — pass rates are a finding to record, not a build failure)");
}

main()
  .then(() => setTimeout(() => process.exit(0), 100))
  .catch((err: unknown) => {
    console.error(err);
    setTimeout(() => process.exit(1), 100);
  });
