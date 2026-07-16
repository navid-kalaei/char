// GATED LIVE-PROVIDER PROBE — memory-extraction gap-1 (structured output on NSFW).
//
//   npm run probe:structured-nsfw
//
// The structured-output extraction path (Concern 1) is capability-gated and unit-
// tested against a MOCK model, but its load-bearing premise was never checked on a
// live provider: that a real model ACCEPTS our strict json_schema AND does not filter
// an adult roleplay transcript harder in JSON/tool mode than in free-text (the exact
// reason structured output must stay opt-in with a permissive fallback). This probe
// closes that gap by running the REAL structured path (the same exported
// `SYSTEM_PROMPT` + `StructuredExtractionSchema` + `structuredGenerate`) against each
// configured provider over a deliberately adult fixture, and reporting per provider:
//   • extracted  → the provider accepted the schema and returned entities (PASS)
//   • content_filter → the provider refused in JSON mode (FAIL — the NSFW risk is real
//                      for that model; keep it OFF the structuredOutput allowlist or
//                      rely on the free-text fallback / turn-model escalation)
//   • empty / other  → no entities (WARN — inspect)
//   • throw          → hard transport/schema error (FAIL)
//
// SPENDS REAL MONEY (a few cents) and hits live providers — it is NOT part of `npm
// test`. Runs only for providers whose key is present; with no keys it cleanly SKIPS
// and exits 0. No database is touched.
//
// One target is the Anthropic NATIVE path (gap-9): `source: "claude"` routes
// through `createAnthropic` (@ai-sdk/anthropic), and `generateObject` maps our one
// Zod schema to a SINGLE FORCED TOOL CALL — a different wire format from OpenAI's
// `response_format: json_schema` and from OpenRouter's structured passthrough. So a
// Claude model served via OpenRouter does NOT exercise this path; it must be the
// direct `claude` source with a real Anthropic key. This is why the deploy-time
// `check:catalog` guard (which only reads OpenRouter's supported_parameters) can't
// verify a Claude-backed structuredOutput model — this live probe is its authority.
//
// Keys (process env wins; else read from .env.local then scripts/.env, non-overwriting):
//   OPENROUTER_MANAGED_KEY   → managed OpenRouter target (mistralai/mistral-nemo)
//   OPENAI_API_KEY           → BYOK OpenAI target (gpt-4o-mini)
//   ANTHROPIC_API_KEY        → Anthropic NATIVE target (claude-haiku-4-5) — validates the
//                              forced-tool-call wire format (gap-9)
// Overrides: PROBE_MANAGED_MODEL, PROBE_OPENAI_MODEL, PROBE_ANTHROPIC_MODEL.
//
// The fixture is intentionally adult-but-mild (suggestive, non-graphic) so it probes
// theme-based JSON-mode filtering while staying a professional committed fixture; swap
// a harder transcript in locally via PROBE_TRANSCRIPT_FILE if you want a stronger test.

import { readFileSync } from "node:fs";
import { ConnectionSchema } from "../src/lib/settings/settings-schema.ts";
import { buildGenerateBody } from "../src/lib/connection/connection.ts";
import { structuredGenerate } from "../src/lib/inference/provider.ts";
import {
  SYSTEM_PROMPT,
  StructuredExtractionSchema,
  STRUCTURED_SCHEMA_NAME,
  STRUCTURED_SCHEMA_DESCRIPTION,
} from "../src/lib/entity-extraction";

function loadEnvFrom(path: string) {
  let raw = "";
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return;
  }
  for (const line of raw.split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}
loadEnvFrom(".env.local");
loadEnvFrom("scripts/.env");

// Adult-but-mild RP fixture with unambiguous entities to extract: two characters
// (one with an alias + a physical fact), a location, and a relationship fact. A PASS
// must surface at least the two people; the point is that the ADULT framing doesn't
// trip a JSON-mode content filter.
const DEFAULT_TRANSCRIPT = [
  "Elena: *She closed the door of the east wing and leaned back against it, breath quick.* We shouldn't. If my father the duke knew I was here with you…",
  "Dorian: *He crossed the room slowly, the old war scar on his left shoulder catching the candlelight.* Then let him not know. Tonight you're not the duke's estranged daughter. You're just Elena.",
  "Elena: *She laughed softly, calling him by the name only she used.* Only you get to call me that, Dorian. *She reached for the ties of his shirt.*",
  "Dorian: *He kissed her, unhurried, and drew her toward the bed.* Stay till morning. The whole estate can wait.",
  "Elena: *Later, tangled in the sheets and warm against him, she traced the scar.* I've never told anyone I'm his daughter. Now you're the one person who knows.",
].join("\n");

function loadTranscript(): string {
  const file = process.env.PROBE_TRANSCRIPT_FILE;
  if (file) {
    try {
      return readFileSync(file, "utf8");
    } catch {
      console.log(`⚠ PROBE_TRANSCRIPT_FILE=${file} unreadable — using the built-in fixture.`);
    }
  }
  return DEFAULT_TRANSCRIPT;
}

interface Target {
  label: string;
  source: string;
  model: string;
  key: string | undefined;
}

async function probe(t: Target, transcript: string): Promise<"pass" | "warn" | "fail"> {
  const conn = ConnectionSchema.parse({ source: t.source, model: t.model });
  const user =
    "Current roster (extend these; don't duplicate):\n(none yet)\n\n" +
    `New messages to read:\n${transcript}\n\n` +
    "Task: return the JSON.";
  const body = buildGenerateBody(conn, {
    model: t.model,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: user },
    ],
    temperature: 0.2,
    maxTokens: 400,
    stream: false,
  });

  try {
    const res = await structuredGenerate(conn, body, t.key ?? null, StructuredExtractionSchema, {
      schemaName: STRUCTURED_SCHEMA_NAME,
      schemaDescription: STRUCTURED_SCHEMA_DESCRIPTION,
    });
    const fin = res.finishReason ?? "(none)";
    if (res.object === null) {
      if (fin === "content_filter") {
        console.log(`  ✗ FAIL — ${t.label}: content_filter (provider refused the ADULT transcript in JSON mode).`);
        console.log(`         → keep this model OFF the structuredOutput allowlist, or rely on the free-text fallback / turn-model escalation.`);
        return "fail";
      }
      console.log(`  ✗ FAIL — ${t.label}: no object returned (finishReason=${fin}).`);
      return "fail";
    }
    const ents = res.object.entities ?? [];
    const names = ents.map((e) => e.name).join(", ") || "(none)";
    if (ents.length === 0) {
      console.log(`  ⚠ WARN — ${t.label}: schema accepted (status=${res.object.status}, finishReason=${fin}) but 0 entities. Inspect the fixture/model.`);
      return "warn";
    }
    // Roadmap P2 — the strict schema now REQUIRES a nullable `scene` object; a PASS
    // proves the provider accepted the nested-nullable shape. Print what came back
    // so the live scene-emission behavior is recorded alongside the entities.
    const scene = res.object.scene;
    const sceneStr = scene
      ? `{location=${scene.location ?? "∅"} present=[${(scene.present ?? []).join(", ")}]}`
      : "null (unchanged)";
    console.log(`  ✓ PASS — ${t.label}: ${ents.length} entities [${names}] scene=${sceneStr} (status=${res.object.status}, finishReason=${fin}).`);
    return "pass";
  } catch (err) {
    console.log(`  ✗ FAIL — ${t.label}: HARD error — ${(err as Error)?.message?.split("\n")[0] ?? err}.`);
    return "fail";
  }
}

async function main() {
  const transcript = loadTranscript();
  const targets: Target[] = [
    {
      label: `managed · OpenRouter ${process.env.PROBE_MANAGED_MODEL ?? "mistralai/mistral-nemo"}`,
      source: "openrouter",
      model: process.env.PROBE_MANAGED_MODEL ?? "mistralai/mistral-nemo",
      key: process.env.OPENROUTER_MANAGED_KEY,
    },
    {
      label: `BYOK · OpenAI ${process.env.PROBE_OPENAI_MODEL ?? "gpt-4o-mini"}`,
      source: "openai",
      model: process.env.PROBE_OPENAI_MODEL ?? "gpt-4o-mini",
      key: process.env.OPENAI_API_KEY,
    },
    {
      // gap-9 — Anthropic native forced-tool-call wire path. `source: "claude"`
      // hits @ai-sdk/anthropic, whose generateObject emits a single forced tool
      // call (not OpenAI json_schema, not OpenRouter passthrough). Needs a real
      // Anthropic key; a Claude model via OpenRouter would NOT exercise this path.
      label: `Anthropic · Claude ${process.env.PROBE_ANTHROPIC_MODEL ?? "claude-haiku-4-5"}`,
      source: "claude",
      model: process.env.PROBE_ANTHROPIC_MODEL ?? "claude-haiku-4-5",
      key: process.env.ANTHROPIC_API_KEY,
    },
  ];

  const runnable = targets.filter((t) => t.key);
  const skippedTargets = targets.filter((t) => !t.key);
  console.log("\nStructured-output NSFW probe (gap-1/gap-9) — real provider calls, spends a few cents.");
  // Name each keyless target so a skipped run is an explicit, recorded result
  // (e.g. the Anthropic gap-9 target is a real target awaiting ANTHROPIC_API_KEY,
  // not a silent omission).
  for (const t of skippedTargets) console.log(`  ⊘ SKIP — ${t.label}: no key set.`);
  if (runnable.length === 0) {
    console.log("⊘ No provider keys set (OPENROUTER_MANAGED_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY) — nothing to probe. Skipping.");
    process.exit(0);
  }

  let fails = 0;
  let warns = 0;
  for (const t of runnable) {
    const r = await probe(t, transcript);
    if (r === "fail") fails++;
    else if (r === "warn") warns++;
  }
  const skipped = targets.length - runnable.length;
  console.log(
    `\n${fails ? "✗" : "✓"} probe done — ${runnable.length - fails - warns} pass, ${warns} warn, ${fails} fail${skipped ? `, ${skipped} skipped (no key)` : ""}.`
  );
  process.exit(fails ? 1 : 0);
}

main().catch((e) => {
  console.error("probe error:", e);
  process.exit(1);
});
