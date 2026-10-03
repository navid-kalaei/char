// Deterministic tests for the Char managed-inference catalog: config loading +
// validation (lib/billing/char-catalog), the BRANDED all-in pricing functions
// (lib/usage-pricing), and the attempt-aware fake-inference seam that drives the
// chat route's backend fallback loop. No server, no DB, no LLM call, no money.
//
// These prove the parts of the catalog money path that are pure:
//   • malformed config / unknown-credential refs fail LOUD on load;
//   • the public projection NEVER leaks backends or API keys;
//   • the branded price is charged with NO commission, identical regardless of
//     token-vs-max basis (so a fallback backend bills the same as the primary);
//   • the fake provider response fails the first N attempts, then succeeds —
//     exactly what the route's failover loop consumes.
//
// Run: node scripts/billing-catalog-tests.ts   (or: npm run test:billing)

import os from "os";
import { writeFileSync, rmSync } from "fs";
import path from "path";

// CONFIG_PATH is captured when char-catalog is first imported, so point it at a
// temp fixture BEFORE the dynamic import below, then rewrite + reload per case.
const cfgPath = path.join(os.tmpdir(), `char-models-test-${process.pid}.yaml`);
process.env.CHAR_MODELS_CONFIG = cfgPath;
// Item #17 — force the FILE source so these pure, no-DB tests exercise the YAML
// validation/pricing path deterministically (never probe Postgres). The cross-
// replica DB-source property is covered by scripts/catalog-replica-tests.ts.
process.env.CHAR_CATALOG_SOURCE = "file";
// A key so the shared at-rest crypto (secret-box) can run in the round-trip test.
process.env.CHAR_SECRETS_KEY ??= "catalog-tests-key";

const cat = await import("../src/lib/billing/char-catalog.ts");
const pricing = await import("../src/lib/billing/usage-pricing.ts");
const fake = await import("../src/lib/billing/fake-inference.ts");
const secretBox = await import("../src/lib/crypto/secret-box.ts");

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

async function writeCfg(yaml: string) {
  writeFileSync(cfgPath, yaml, "utf-8");
  return cat.reloadCharConfig();
}

async function expectThrows(name: string, yaml: string) {
  writeFileSync(cfgPath, yaml, "utf-8");
  try {
    await cat.reloadCharConfig();
    check(name, false, "expected a throw, got none");
  } catch {
    check(name, true);
  }
}

const VALID = `
credentials:
  or-primary:
    provider: openrouter
    apiKey: sk-or-AAA
  or-secondary:
    provider: openrouter
    apiKey: sk-or-BBB
  openai-main:
    provider: openai
    apiKey: sk-CCC
defaultModelId: char-fast
catalog:
  - id: char-fast
    name: Char Fast
    description: Quick replies.
    price: { inputPerMillion: 0.5, outputPerMillion: 1.5 }
    backends:
      - { credential: or-primary, model: openai/gpt-4o-mini, priority: 1 }
      - { credential: or-secondary, model: openai/gpt-4o-mini, priority: 2 }
      - { credential: openai-main, model: gpt-4o-mini, priority: 3 }
  - id: char-smart
    name: Char Smart
    description: Deeper reasoning.
    price: { inputPerMillion: 3, outputPerMillion: 15 }
    backends:
      - { credential: or-primary, model: anthropic/claude-sonnet-4, priority: 1 }
  - id: char-internal
    name: Internal
    showToUsers: false
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: or-primary, model: secret-model, priority: 1 }
  - id: char-off
    name: Disabled
    enabled: false
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: or-primary, model: off-model, priority: 1 }
`;

async function main() {
  console.log("\nTEST 1 — valid config loads, resolves, projects");
  {
    const config = await writeCfg(VALID);
    check("config loads", config !== null);
    check("3 credentials parsed", Object.keys(config!.credentials).length === 3);
    const fast = await cat.resolveCatalogModel("char-fast");
    check("resolveCatalogModel returns enabled model", fast?.id === "char-fast");
    check("backends sorted by priority", fast?.backends[0]?.priority === 1 && fast.backends[2]?.priority === 3);
    check("disabled model resolves to null", (await cat.resolveCatalogModel("char-off")) === null);
    check("default model id", (await cat.defaultCatalogModelId()) === "char-fast");
    check("catalog enabled", (await cat.isCharCatalogEnabled()) === true);
  }

  console.log("\nTEST 2 — public projection strips backends + keys, hides internal/disabled");
  {
    const pub = await cat.getPublicCatalog();
    const ids = pub.map((m) => m.id);
    check("only enabled+shown models", ids.includes("char-fast") && ids.includes("char-smart"));
    check("hidden model excluded", !ids.includes("char-internal"));
    check("disabled model excluded", !ids.includes("char-off"));
    const serialized = JSON.stringify(pub);
    check("no 'backends' in public payload", !serialized.includes("backends"));
    check("no 'apiKey'/'credential' in public payload", !/apiKey|credential|sk-or-/.test(serialized));
    check("price fields present", typeof pub[0]?.inputPerMillion === "number");
  }

  console.log("\nTEST 3 — admin view exposes structure but never keys");
  {
    const view = await cat.getAdminCatalogView();
    check("admin view ok", view.ok === true && view.present === true);
    check("credential hasKey flag set, key value absent", view.credentials.every((c) => c.hasKey === true));
    check("no raw key in admin payload", !/sk-or-|sk-CCC/.test(JSON.stringify(view)));
    const fast = view.catalog.find((m) => m.id === "char-fast")!;
    check("backends resolve", fast.backends.every((b) => b.credentialResolved));
  }

  console.log("\nTEST 4 — malformed config fails LOUD on load");
  {
    await expectThrows("unknown credential reference throws", `
credentials:
  a: { provider: openrouter, apiKey: k }
catalog:
  - id: m
    name: M
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: does-not-exist, model: x, priority: 1 }
`);
    await expectThrows("unknown provider throws", `
credentials:
  a: { provider: not-a-provider, apiKey: k }
catalog:
  - id: m
    name: M
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: a, model: x, priority: 1 }
`);
    await expectThrows("negative price throws", `
credentials:
  a: { provider: openrouter, apiKey: k }
catalog:
  - id: m
    name: M
    price: { inputPerMillion: -1, outputPerMillion: 2 }
    backends:
      - { credential: a, model: x, priority: 1 }
`);
    // 2026-10-01: a providerPrefs block mis-indented under a backend's cost
    // parsed clean and routed nothing — the price shape is now closed.
    await expectThrows("an unknown key inside a cost block throws (mis-indented sibling)", `
credentials:
  a: { provider: openrouter, apiKey: k }
catalog:
  - id: m
    name: M
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - credential: a
        model: x
        priority: 1
        cost:
          inputPerMillion: 1
          outputPerMillion: 2
          providerPrefs: { ignore: [together] }
`);
    await expectThrows("no backends throws", `
credentials:
  a: { provider: openrouter, apiKey: k }
catalog:
  - id: m
    name: M
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends: []
`);
    await expectThrows("duplicate id throws", `
credentials:
  a: { provider: openrouter, apiKey: k }
catalog:
  - id: dup
    name: A
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends: [{ credential: a, model: x, priority: 1 }]
  - id: dup
    name: B
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends: [{ credential: a, model: y, priority: 1 }]
`);
  }

  console.log("\nTEST 5 — branded ALL-IN pricing (no commission, backend-independent)");
  {
    const price = { inputPerMillion: 0.5, outputPerMillion: 1.5 };
    // 1000 in + 1000 out = 0.0005 + 0.0015 = $0.002 = 2000 µUSD.
    const max = pricing.quoteMaxFromPriceMicro(price, 1000, 1000);
    check("quoteMaxFromPriceMicro 1k/1k = 2000 µUSD", max.costMicro === 2000, String(max.costMicro));
    check("branded price is always priceKnown", max.priceKnown === true);
    const settle = pricing.quoteFromTokensPriceMicro(price, 1000, 1000);
    check("quoteFromTokensPriceMicro 1k/1k = 2000 µUSD", settle.costMicro === 2000, String(settle.costMicro));
    // Different rates: $3/M in, $15/M out, 1000/1000 = 0.003 + 0.015 = 18000 µUSD.
    const smart = pricing.quoteFromTokensPriceMicro({ inputPerMillion: 3, outputPerMillion: 15 }, 1000, 1000);
    check("branded smart 1k/1k = 18000 µUSD", smart.costMicro === 18000, String(smart.costMicro));
    // Reserve ceils; debit rounds nearest — never under-reserve.
    check("reserve ≥ settle for same tokens", max.costMicro >= settle.costMicro);
    check("zero tokens = 0", pricing.quoteFromTokensPriceMicro(price, 0, 0).costMicro === 0);
  }

  console.log("\nTEST 6 — attempt-aware fake response drives the failover loop");
  {
    const cfg = fake.resolveFakeConfig({ failFirst: 2, failStatus: 503, costUsd: 0.01, reply: "hi" });
    check("config carries failFirst/failStatus", cfg.failFirst === 2 && cfg.failStatus === 503);
    const a0 = fake.fakeChatStreamResponse(cfg, 0);
    const a1 = fake.fakeChatStreamResponse(cfg, 1);
    const a2 = fake.fakeChatStreamResponse(cfg, 2);
    check("attempt 0 fails with failStatus", a0.status === 503 && a0.ok === false);
    check("attempt 1 fails with failStatus", a1.status === 503 && a1.ok === false);
    check("attempt 2 succeeds (streamable 200)", a2.status === 200 && a2.body !== null);
    // failFirst=0 → primary serves immediately (the normal fake path).
    const ok0 = fake.fakeChatStreamResponse(fake.resolveFakeConfig({ failFirst: 0 }), 0);
    check("failFirst=0 → attempt 0 succeeds", ok0.status === 200);
    // fail-fast: a 400 status is what the route treats as terminal (no failover).
    const cfg400 = fake.resolveFakeConfig({ failFirst: 1, failStatus: 400 });
    check("failStatus=400 attempt 0 returns 400", fake.fakeChatStreamResponse(cfg400, 0).status === 400);
  }

  console.log("\nTEST 7 — admin VIEW read-only defaults (mutations are DB-backed)");
  {
    // Item #17 — admin MUTATIONS (adminSet*/adminMove*) now write to Postgres
    // (mutateDoc), so their round-trip + validation-rollback + unknown-model + no-
    // catalog coverage lives in the DB-backed scripts/catalog-replica-tests.ts.
    // Here we only assert the read-only projection defaults over the file source.
    await writeCfg(VALID);
    const view = await cat.getAdminCatalogView();
    check("structuredOutput defaults off", view.catalog.find((m) => m.id === "char-smart")!.structuredOutput === false);
    check("admin view exposes no api keys", JSON.stringify(view).includes("sk-or-") === false);
  }

  console.log("\nTEST 8 — Item 11: optional backend `cost` (real COGS) parses + degrades");
  {
    // A backend may declare `cost` (operator's real upstream $/1M) distinct from
    // the model's all-in `price`. Optional — omit and the base cost falls back.
    const withCost = await writeCfg(`
credentials:
  a: { provider: openrouter, apiKey: k }
catalog:
  - id: m
    name: M
    price: { inputPerMillion: 3, outputPerMillion: 15 }
    backends:
      - { credential: a, model: openai/gpt-4o, priority: 1, cost: { inputPerMillion: 2.5, outputPerMillion: 10 } }
      - { credential: a, model: openai/gpt-4o, priority: 2 }
`);
    const m = withCost!.catalog.find((x) => x.id === "m")!;
    check("primary backend cost parsed", m.backends[0]?.cost?.inputPerMillion === 2.5 && m.backends[0].cost.outputPerMillion === 10);
    check("cost is optional — absent on fallback backend", m.backends[1]?.cost === undefined);
    // Admin view surfaces it (margin observability), still no keys.
    const view = await cat.getAdminCatalogView();
    const vb = view.catalog.find((x) => x.id === "m")!.backends;
    check("admin view carries backend cost", vb[0]?.cost?.inputPerMillion === 2.5);
    check("admin view fallback backend has no cost", vb[1]?.cost === undefined);
    // COGS base off the declared cost — independent of the substring table.
    const base = pricing.quoteBaseCostMicro({
      providerCostUsd: null,
      backendCost: m.backends[0]?.cost ?? null,
      realModel: m.backends[0]?.model ?? "",
      promptTokens: 1000,
      completionTokens: 1000,
    });
    // 2.5/M in + 10/M out over 1k/1k = 0.0025 + 0.010 = $0.0125 = 12500 µUSD.
    check("declared backend cost drives the COGS base", base.costMicro === 12_500 && base.priceKnown === true, String(base.costMicro));

    // A malformed backend cost fails LOUD, same as a bad top-level price.
    await expectThrows("negative backend cost throws", `
credentials:
  a: { provider: openrouter, apiKey: k }
catalog:
  - id: m
    name: M
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: a, model: x, priority: 1, cost: { inputPerMillion: -1, outputPerMillion: 2 } }
`);
    await writeCfg(VALID); // restore
  }

  console.log("\nTEST 8b — providerPrefs: the declared block round-trips, the policy derives the routing");
  {
    const PREFS = `
credentials:
  a: { provider: openrouter, apiKey: k }
catalog:
  - id: m
    name: M
    price: { inputPerMillion: 3, outputPerMillion: 9 }
    backends:
      - credential: a
        model: x/y
        priority: 1
        providerPrefs: { order: [baseten/fp4], ignore: [together], sort: throughput, requireParameters: false, dataCollection: allow, zdr: true }
`;
    const cfg = await writeCfg(PREFS);
    const b = cfg!.catalog[0]!.backends[0]!;
    check(
      "declared prefs parse every allowed key and round-trip exactly",
      JSON.stringify(b.providerPrefs) ===
        JSON.stringify({ order: ["baseten/fp4"], ignore: ["together"], sort: "throughput", requireParameters: false, dataCollection: "allow", zdr: true }),
      JSON.stringify(b.providerPrefs)
    );
    // The policy applies unconditionally: declared overrides win, the ceiling is
    // derived from the ESTIMATE (price / MARGIN_TARGET × PRICE_CEILING_FACTOR =
    // 3/3×1.5 = 1.5 in, 9/3×1.5 = 4.5 out).
    check("routing keeps the declared overrides (order pinned → no sort)", b.routing?.sort === undefined && b.routing?.requireParameters === false && b.routing?.dataCollection === "allow");
    check("routing derives max_price from the estimate", b.routing?.maxPrice?.prompt === 1.5 && b.routing?.maxPrice?.completion === 4.5, JSON.stringify(b.routing?.maxPrice));
    check("declared block is untouched by the derivation", !("maxPrice" in (b.providerPrefs ?? {})));

    await expectThrows("an unknown providerPrefs key throws", `
credentials:
  a: { provider: openrouter, apiKey: k }
catalog:
  - id: m
    name: M
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: a, model: x, priority: 1, providerPrefs: { order: [a], bogus: true } }
`);
    // maxPrice is DERIVED ONLY — an authored ceiling would let the router and
    // the charge clamp disagree.
    await expectThrows("an authored maxPrice throws", `
credentials:
  a: { provider: openrouter, apiKey: k }
catalog:
  - id: m
    name: M
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: a, model: x, priority: 1, providerPrefs: { maxPrice: { prompt: 1, completion: 2 } } }
`);
    await expectThrows("a bad sort value throws", `
credentials:
  a: { provider: openrouter, apiKey: k }
catalog:
  - id: m
    name: M
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: a, model: x, priority: 1, providerPrefs: { sort: fastest } }
`);
    await writeCfg(VALID); // restore
  }

  console.log("\nTEST 9 — Item 13: reasoning FLAG drives the boot gate (not a name regex)");
  {
    // `reasoning` parses (lenient boolean, default false); the boot gate
    // findUnreservedReasoningModels keys off the FLAG, so a reasoning-LOOKING model
    // id that isn't flagged is NOT policed (a regex typo can't refuse boot), and a
    // flagged model without a multiplier IS an offender.
    const cfg = await writeCfg(`
credentials:
  a: { provider: openrouter, apiKey: k }
catalog:
  - id: char-reason-unreserved
    name: Reason (no mult)
    reasoning: true
    price: { inputPerMillion: 3, outputPerMillion: 15 }
    backends:
      - { credential: a, model: some/renamed-thinker, priority: 1 }
  - id: char-reason-ok
    name: Reason (covered)
    reasoning: true
    reasoningReserveMultiplier: 3
    price: { inputPerMillion: 3, outputPerMillion: 15 }
    backends:
      - { credential: a, model: some/renamed-thinker, priority: 1 }
  - id: char-looks-reasoning
    name: Looks like o3 but unflagged
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: a, model: openai/o3, priority: 1 }
`);
    const byId = (id: string) => cfg!.catalog.find((m) => m.id === id)!;
    check("reasoning:true parses", byId("char-reason-unreserved").reasoning === true);
    check("reasoning defaults false when absent", byId("char-looks-reasoning").reasoning === false);

    const offenders = cat.findUnreservedReasoningModels(cfg!);
    const offIds = offenders.map((o) => o.model);
    check("flagged + no multiplier IS a boot offender", offIds.includes("char-reason-unreserved"));
    check("flagged + multiplier is NOT an offender", !offIds.includes("char-reason-ok"));
    check(
      "reasoning-LOOKING name but unflagged is NOT policed by the boot gate (flag, not regex)",
      !offIds.includes("char-looks-reasoning")
    );
    check("offender reports its primary backend", offenders.find((o) => o.model === "char-reason-unreserved")?.backend === "some/renamed-thinker");
    await writeCfg(VALID); // restore
  }

  console.log("\nTEST 10 — Item 13: explicit `tokenizer` field parses, validates, resolves");
  {
    const cfg = await writeCfg(`
credentials:
  a: { provider: openrouter, apiKey: k }
catalog:
  - id: char-pinned-tok
    name: Pinned tokenizer
    tokenizer: mistral
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: a, model: openai/gpt-4o-mini, priority: 1 }
  - id: char-sniff-tok
    name: Sniffed from backend
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: a, model: openai/gpt-4o-mini, priority: 1 }
`);
    const pinned = cfg!.catalog.find((m) => m.id === "char-pinned-tok")!;
    const sniff = cfg!.catalog.find((m) => m.id === "char-sniff-tok")!;
    check("explicit tokenizer parses", pinned.tokenizer === "mistral");
    check("tokenizer absent → undefined", sniff.tokenizer === undefined);
    // catalogTokenizerId: explicit field wins over the backend sniff…
    check("catalogTokenizerId honors the explicit field", cat.catalogTokenizerId(pinned) === "mistral");
    // …else it name-sniffs the PRIMARY backend (never the branded id, which no
    // sniffer recognises → the char/4 degrade this item fixes).
    check("catalogTokenizerId sniffs the primary backend when unset", cat.catalogTokenizerId(sniff) === "o200k_base");
    // Admin view surfaces both (observability).
    const view = await cat.getAdminCatalogView();
    check("admin view carries tokenizer", view.catalog.find((m) => m.id === "char-pinned-tok")!.tokenizer === "mistral");

    // An UNKNOWN tokenizer id fails LOUD on load (strict enum — unlike the lenient
    // boolean flags, a bad value here would mis-count every managed turn).
    await expectThrows("unknown tokenizer id throws", `
credentials:
  a: { provider: openrouter, apiKey: k }
catalog:
  - id: m
    name: M
    tokenizer: gpt-9000
    price: { inputPerMillion: 1, outputPerMillion: 2 }
    backends:
      - { credential: a, model: x, priority: 1 }
`);
    await writeCfg(VALID); // restore
  }

  // ── Item #17: at-rest credential crypto (secret-box) round-trips ────────────
  // The catalog stores its credentials block as ONE AES-256-GCM ciphertext; a
  // round-trip must be lossless (else a managed turn resolves the wrong key), the
  // ciphertext must NOT reveal the plaintext, and a plaintext legacy value must
  // pass through unchanged (lazy migration).
  {
    const creds = JSON.stringify({
      "or-primary": { name: "or-primary", provider: "openrouter", apiKey: "sk-or-SECRET-123" },
    });
    const enc = secretBox.encryptString(creds);
    check("secret-box: ciphertext is prefixed + not plaintext", secretBox.isEncrypted(enc) && !enc.includes("sk-or-SECRET-123"));
    check("secret-box: decrypt round-trips exactly", secretBox.decryptString(enc) === creds);
    check("secret-box: plaintext legacy passes through", secretBox.decryptString("plain-value") === "plain-value");
  }

  // ── Margin guard: the admin-write price-vs-declared-cost assert ──
  // assertPriceCoversDeclaredCosts is what mutateCatalog runs on EVERY admin
  // edit — the deterministic half of price-below-cost protection (the realized
  // sweep watches the ledger side daily).
  {
    console.log("\nMargin guards (price vs cost)");
    const root = (priceOut: number, costOut?: number) => ({
      catalog: [
        {
          id: "m1",
          price: { inputPerMillion: 1, outputPerMillion: priceOut },
          backends: [
            {
              credential: "or-primary",
              model: "vendor/model-x",
              priority: 1,
              ...(costOut != null ? { cost: { inputPerMillion: 0.5, outputPerMillion: costOut } } : {}),
            },
          ],
        },
      ],
    });
    try {
      cat.assertPriceCoversDeclaredCosts(root(2, 1.5));
      check("price above declared cost passes", true);
    } catch (e) {
      check("price above declared cost passes", false, String(e));
    }
    try {
      cat.assertPriceCoversDeclaredCosts(root(1, 1.5));
      check("price BELOW declared cost throws (admin edit rejected)", false, "no throw");
    } catch {
      check("price BELOW declared cost throws (admin edit rejected)", true);
    }
    try {
      cat.assertPriceCoversDeclaredCosts(root(2)); // no declared cost → nothing to compare
      check("no declared cost → passes (sweep owns live pricing)", true);
    } catch (e) {
      check("no declared cost → passes (sweep owns live pricing)", false, String(e));
    }

  }

  rmSync(cfgPath, { force: true });
  const color = fail === 0 ? "\x1b[32m" : "\x1b[31m";
  console.log(`\n${color}=== ${pass} passed, ${fail} failed ===\x1b[0m`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  rmSync(cfgPath, { force: true });
  console.error("harness error:", e);
  process.exit(2);
});
