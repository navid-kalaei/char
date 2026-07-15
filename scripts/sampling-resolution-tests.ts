// Tests for the layered generation-sampling resolution (src/lib/sampling.ts) and
// the managed-precedence fix in resolveBackendConnection (src/lib/connection.ts).
//
// Pure — no DB, no network. Guards:
//   - character overrides the connection per field; only set fields override
//   - later layers (future per-chat) win over earlier (character)
//   - maxTokens is never a sampling field
//   - managed defaultSampling only seeds where the user hasn't customized
//   - resolveBackendConnection no longer overrides sampling on the chat path,
//     but still applies it for the health-probe caller
//
//   npm run test:sampling

import { resolveEffectiveSampling, seedManagedSampling } from "../src/lib/inference/sampling.ts";
import { resolveBackendConnection } from "../src/lib/connection/connection.ts";
import { DEFAULT_CONNECTION } from "../src/lib/settings/settings-schema.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

const base = {
  temperature: 0.9,
  topP: 1.0,
  frequencyPenalty: 0,
  presencePenalty: 0,
};

// --- resolveEffectiveSampling --------------------------------------------------
{
  const r = resolveEffectiveSampling(base);
  check("no layers → base unchanged", r.temperature === 0.9 && r.topP === 1.0);

  const r2 = resolveEffectiveSampling(base, { temperature: 1.3 });
  check("character overrides temperature only", r2.temperature === 1.3 && r2.topP === 1.0);

  const r3 = resolveEffectiveSampling(base, { temperature: 0.6, presencePenalty: 0.5 });
  check(
    "character overrides multiple fields, leaves the rest",
    r3.temperature === 0.6 && r3.presencePenalty === 0.5 && r3.topP === 1.0 && r3.frequencyPenalty === 0
  );

  const r4 = resolveEffectiveSampling(base, undefined, null);
  check("undefined/null layers are a no-op", r4.temperature === 0.9 && r4.topP === 1.0);

  // weakest → strongest: character then chat; chat wins on overlap.
  const r5 = resolveEffectiveSampling(base, { temperature: 1.3, topP: 0.95 }, { temperature: 0.7 });
  check("later layer (chat) wins over earlier (character)", r5.temperature === 0.7 && r5.topP === 0.95);

  const r6 = resolveEffectiveSampling(base, { temperature: Number.NaN, topP: 0.8 });
  check("NaN field ignored, valid field applied", r6.temperature === 0.9 && r6.topP === 0.8);
}

// --- seedManagedSampling -------------------------------------------------------
{
  const defaults = { temperature: 0.9, topP: 1.0 };

  const s1 = seedManagedSampling({ temperature: 0.9, topP: 1.0 }, { temperature: 1.0, topP: 1.0 }, defaults);
  check("seeds temp+topP when connection is at factory default", s1.temperature === 1.0 && s1.topP === 1.0);

  const s2 = seedManagedSampling({ temperature: 1.2, topP: 1.0 }, { temperature: 1.0, topP: 1.0 }, defaults);
  check("does NOT clobber a customized temperature", s2.temperature === undefined && s2.topP === 1.0);

  const s3 = seedManagedSampling({ temperature: 0.9, topP: 1.0 }, null, defaults);
  check("no modelSampling → seeds nothing", Object.keys(s3).length === 0);

  const s4 = seedManagedSampling({ temperature: 0.9, topP: 1.0 }, { temperature: 1.0 }, defaults);
  check("only seeds the fields the model sets", s4.temperature === 1.0 && s4.topP === undefined);
}

// --- resolveBackendConnection (the precedence fix) -----------------------------
{
  const cred = { provider: "openrouter" };
  const backend = { model: "some/model" };
  const userConn = { ...DEFAULT_CONNECTION, temperature: 0.7, topP: 0.85 };

  // Chat path: no sampling arg → the connection's resolved value must win.
  const chat = resolveBackendConnection(userConn, cred, backend, 300);
  check(
    "chat path: connection sampling wins (no defaultSampling override)",
    chat.temperature === 0.7 && chat.topP === 0.85
  );
  check("chat path: maxTokens applied, model swapped", chat.maxTokens === 300 && chat.model === "some/model");

  // Health-probe path: explicit sampling arg still applies (unchanged).
  const probe = resolveBackendConnection(userConn, cred, backend, 1, { temperature: 1.0, topP: 1.0 });
  check("health path: explicit defaultSampling still applies", probe.temperature === 1.0 && probe.topP === 1.0);
}

const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
process.exit(fail === 0 ? 0 : 1);
