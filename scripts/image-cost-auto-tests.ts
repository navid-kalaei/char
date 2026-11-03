// The image market-tracking cost basis — the DB half (fragility rule 15: the
// doc write and the loader overlay are only verified by execution):
//
//   npm run test:image-cost-auto      (needs DATABASE_URL / .env.local + DB up)
//
// Seeds a real image catalog doc from a fixture, runs the refresh with an
// INJECTED Venice price feed (no network), and asserts end to end through
// `loadImageCatalog` — the one read the hold, the settle and the buttons share:
// the YAML agreeing with the market writes nothing; a rise applies at once and
// re-prices the row; a fall waits out the 7-day clock (backdated) and steps
// ≤ 30 %; an unreadable feed or a model Venice no longer lists changes nothing;
// a repointed checkpoint ignores its stale row; the deploy's force-reimport
// does not clobber an applied cost; `--reset` puts the YAML price back.
//
// Teardown: the image_catalog "global" + "cost_auto" rows restored from their
// snapshots (no user-keyed rows are written).
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { ensureDatabaseUrl, setTestModerationConfig } from "./test-support.ts";

ensureDatabaseUrl();
// Screen OFF: the loaded price is then the render price alone, which is what
// this suite asserts (the screen share has its own suite).
setTestModerationConfig({ imageScreen: "off" });
const RUN = randomUUID().slice(0, 8);
const A = `test-ica-${RUN}-a`;
const B = `test-ica-${RUN}-b`;
const CKPT_A = `ckpt-a-${RUN}`;
const CKPT_B = `ckpt-b-${RUN}`;
const cfgPath = path.join(os.tmpdir(), `char-ica-test-${process.pid}.yaml`);
process.env.CHAR_IMAGE_MODELS_CONFIG = cfgPath;
process.env.CHAR_IMAGE_MODELS_RELOAD_TTL_MS = "0";
process.env.CHAR_SECRETS_KEY ??= "ica-tests-key";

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

const row = (id: string, ckpt: string) => `
  - id: ${id}
    name: ${id}
    hintTag: test
    enabled: true
    priceMicroPerImage: 30000
    costMicroPerImage: 10000
    promptFormat: prose
    explicitCapable: true
    capabilities: []
    backend:
      provider: venice
      credential: venice
      checkpoint: ${ckpt}
      params: { width: 832, height: 1216, steps: 30, guidance: 5, sampler: dpmpp_2m }`;
const yamlWith = (ckptA: string) => `credentials:\n  venice: test-key\ncatalog:${row(A, ckptA)}${row(B, CKPT_B)}\n`;

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
type Snap = { data: unknown; updated_at: string | number } | null;
async function snap(id: string): Promise<Snap> {
  const r = await pool.query<{ data: unknown; updated_at: string | number }>(`SELECT data, updated_at FROM image_catalog WHERE id = $1`, [id]);
  return r.rows[0] ?? null;
}
async function restore(id: string, s: Snap): Promise<void> {
  if (!s) {
    await pool.query(`DELETE FROM image_catalog WHERE id = $1`, [id]);
    return;
  }
  await pool.query(
    `INSERT INTO image_catalog (id, data, updated_at) VALUES ($1, $2, $3)
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
    [id, JSON.stringify(s.data), s.updated_at],
  );
}

async function main(): Promise<void> {
  const globalSnap = await snap("global");
  const autoSnap = await snap("cost_auto");
  try {
    const cat = await import("../src/lib/images/image-catalog.ts");
    const ia = await import("../src/lib/images/image-cost-auto.ts");
    writeFileSync(cfgPath, yamlWith(CKPT_A));
    await cat.reimportImageCatalogFromFile();

    const feed = (a: number | null, b: number | null) => async () => {
      const prices = new Map<string, number>();
      if (a != null) prices.set(CKPT_A, a);
      if (b != null) prices.set(CKPT_B, b);
      return { ok: true as const, prices };
    };
    const priceOf = async (id: string) => {
      const m = (await cat.reloadImageCatalog())?.catalog.find((x) => x.id === id);
      return { price: m?.priceMicroPerImage, cost: m?.costMicroPerImage };
    };
    const mine = async () => {
      const rows = await ia.readImageAutoCosts({ fresh: true });
      return { a: rows[A], b: rows[B] };
    };
    const day0 = new Date("2026-11-01T00:00:00Z");
    const days = (n: number) => new Date(day0.getTime() + n * 86_400_000);

    console.log("\nimage cost-auto:");
    let r = await ia.refreshImageAutoCosts({ prices: feed(10_000, 10_000), now: day0 });
    check("market == YAML → no change, no row written", r.ok && r.changes.length === 0 && !(await mine()).a, JSON.stringify(r));
    check("…and the price is the YAML's", (await priceOf(A)).price === 30_000);

    r = await ia.refreshImageAutoCosts({ prices: feed(12_000, 10_500), now: day0 });
    check("a +20 % rise applies at once; +5 % holds", r.changes.length === 1 && r.changes[0]?.model === A && r.changes[0]?.action === "raise", JSON.stringify(r.changes));
    const pa = await priceOf(A);
    check("loaded catalog re-prices from the applied cost (cost 12 000 → price 36 000)", pa.cost === 12_000 && pa.price === 36_000, JSON.stringify(pa));
    check("the +5 % model keeps its YAML price", (await priceOf(B)).price === 30_000);

    // The deploy path: a force reimport rewrites "global" only.
    await cat.reimportImageCatalogFromFile();
    check("force reimport does not clobber an applied cost", (await priceOf(A)).price === 36_000);

    r = await ia.refreshImageAutoCosts({ prices: feed(6_000, 10_000), now: days(1) });
    check("a fall does NOT apply on day one (clock starts)", r.changes.length === 0 && (await priceOf(A)).price === 36_000 && !!(await mine()).a?.pendingLowerSince);
    r = await ia.refreshImageAutoCosts({ prices: feed(6_000, 10_000), now: days(5) });
    check("…nor on day five", r.changes.length === 0 && (await priceOf(A)).price === 36_000);
    r = await ia.refreshImageAutoCosts({ prices: feed(6_000, 10_000), now: days(8) });
    const afterLower = await priceOf(A);
    check("after 7 days it steps down ≤ 30 % (12 000 → 8 400, price 25 200)", r.changes[0]?.action === "lower" && afterLower.cost === 8_400 && afterLower.price === 25_200, JSON.stringify(afterLower));

    r = await ia.refreshImageAutoCosts({ prices: async () => ({ ok: false as const, error: "HTTP 503" }), now: days(9) });
    check("an unreadable feed → ok:false and nothing moves", !r.ok && (await priceOf(A)).price === 25_200);

    r = await ia.refreshImageAutoCosts({ prices: feed(null, 10_000), now: days(10) });
    check("a model Venice no longer lists → reported, nothing moves", r.missing.includes(A) && (await priceOf(A)).price === 25_200);

    writeFileSync(cfgPath, yamlWith(`${CKPT_A}-new`));
    await cat.reimportImageCatalogFromFile();
    check("a repointed checkpoint ignores its stale row (YAML price again)", (await priceOf(A)).price === 30_000);
    writeFileSync(cfgPath, yamlWith(CKPT_A));
    await cat.reimportImageCatalogFromFile();

    const n = await ia.resetImageAutoCost(A);
    check("--reset drops the row and the YAML price stands", n === 1 && (await priceOf(A)).price === 30_000 && !(await mine()).a);
  } finally {
    await restore("global", globalSnap);
    await restore("cost_auto", autoSnap);
    await pool.end();
  }
}

main()
  .catch((e) => {
    console.error(e);
    fail++;
  })
  .finally(() => {
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  });
