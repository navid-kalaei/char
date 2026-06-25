// Proves src/lib/validators.ts: the client-boundary response schemas accept a
// representative real payload and reject a malformed one. Pure (no DB / no
// network) — validators.ts imports only zod.
//
//   Run: node --import ./scripts/ts-register.mjs scripts/validators-tests.ts

import {
  ConnectionKeysSchema,
  ModelsResponseSchema,
  AppliedConnectionSchema,
  UsageResultSchema,
  CharHealthResponseSchema,
} from "../src/lib/validators.ts";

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

/** Asserts schema.parse succeeds on `value`. */
function accepts(name: string, schema: { parse: (v: unknown) => unknown }, value: unknown) {
  try {
    schema.parse(value);
    check(name, true);
  } catch (err) {
    check(name, false, err instanceof Error ? err.message : String(err));
  }
}

/** Asserts schema.parse THROWS on `value`. */
function rejects(name: string, schema: { parse: (v: unknown) => unknown }, value: unknown) {
  try {
    schema.parse(value);
    check(name, false, "expected parse to throw");
  } catch {
    check(name, true);
  }
}

console.log("\nValidators — connection / model picker");
accepts("ConnectionKeys: populated", ConnectionKeysSchema, {
  keys: { openai: [{ id: "k1" }], anthropic: null },
});
accepts("ConnectionKeys: empty body tolerated", ConnectionKeysSchema, {});
accepts("ModelsResponse: list", ModelsResponseSchema, {
  models: [{ id: "gpt-4o", name: "GPT-4o" }, { id: "bare-id" }],
});
accepts("ModelsResponse: missing models tolerated", ModelsResponseSchema, {});
rejects("ModelsResponse: model without id rejected", ModelsResponseSchema, {
  models: [{ name: "no id" }],
});
accepts("AppliedConnection: full", AppliedConnectionSchema, {
  source: "char",
  sourceLabel: "Char — managed",
  model: "char-default",
  activeProfileId: "default",
});
rejects("AppliedConnection: missing field rejected", AppliedConnectionSchema, {
  source: "char",
  model: "x",
});

console.log("\nValidators — usage log");
accepts("UsageResult: with rows", UsageResultSchema, {
  totals: { requests: 2, tokens: 100, costUsd: 0.01 },
  rows: [
    {
      id: "u1",
      userId: "user1",
      createdAt: new Date(0).toISOString(),
      kind: "chat",
      provider: "openai",
      model: "gpt-4o",
      chatId: "c1",
      characterId: null,
      promptTokens: 40,
      completionTokens: 60,
      totalTokens: 100,
      tokenSource: "provider",
      costUsd: 0.01,
      priceKnown: true,
    },
  ],
  page: 1,
  pageSize: 50,
  total: 1,
});
accepts("UsageResult: empty rows", UsageResultSchema, {
  totals: { requests: 0, tokens: 0, costUsd: 0 },
  rows: [],
  page: 1,
  pageSize: 50,
  total: 0,
});
rejects("UsageResult: totals wrong type rejected", UsageResultSchema, {
  totals: { requests: "two", tokens: 0, costUsd: 0 },
  rows: [],
  page: 1,
  pageSize: 50,
  total: 0,
});

console.log("\nValidators — managed-catalog health");
accepts("CharHealth: report present", CharHealthResponseSchema, {
  report: {
    checkedAt: new Date(0).toISOString(),
    ok: true,
    present: true,
    durationMs: 1234,
    models: [
      {
        id: "char-default",
        name: "Default",
        enabled: true,
        showToUsers: true,
        available: true,
        backends: [
          { credential: "cred-a", model: "real-model", priority: 1, ok: true, status: 200, latencyMs: 42 },
        ],
      },
    ],
  },
});
accepts("CharHealth: report absent tolerated", CharHealthResponseSchema, {});
rejects("CharHealth: backend missing latencyMs rejected", CharHealthResponseSchema, {
  report: {
    checkedAt: new Date(0).toISOString(),
    ok: true,
    present: true,
    durationMs: 1,
    models: [
      {
        id: "m",
        name: "M",
        enabled: true,
        showToUsers: true,
        available: false,
        backends: [{ credential: "c", model: "x", priority: 1, ok: false, status: null }],
      },
    ],
  },
});

console.log(`\n${fail === 0 ? "\x1b[32m" : "\x1b[31m"}${pass} passed, ${fail} failed\x1b[0m\n`);
process.exit(fail === 0 ? 0 : 1);
