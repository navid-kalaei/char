// I2 wire check: drive the REAL render path (catalog → generate.ts join →
// novitaRender body build) and capture the outgoing HTTP body without spending.
// Novita is down, so this is what proves the request carries the new negatives.
import "../../../src/db/load-env.ts";
import { loadImageCatalog } from "../../../src/lib/images/image-catalog.ts";
import { renderImage } from "../../../src/lib/images/render.ts";
import { pgPool } from "../../../src/lib/auth/db.ts";

const ANATOMY = "deformed, bad anatomy, bad hands, extra fingers, fused fingers, extra limbs, missing limb, malformed, mutated, watermark, signature, text".split(", ");
const PONY = ["realistic","realistic-soft","glamour","fantasy","stylized","anime-bold","anime-detailed","anime-adult"];
const ILL = ["anime","anime-soft","anime-ink","anthro"];
const UNTOUCHED = ["anime-classic","cinematic","photo","natural","intimate","quick"];

class Captured extends Error {
  body: string;
  constructor(body: string) { super("captured"); this.body = body; }
}
const realFetch = globalThis.fetch;
globalThis.fetch = ((_url: string, init?: RequestInit) => {
  throw new Captured(String(init?.body ?? ""));
}) as typeof fetch;

async function wireBody(id: string): Promise<{ prompt: string; negative_prompt: string }> {
  const cfg = await loadImageCatalog();
  const m = cfg!.catalog.find((x) => x.id === id);
  if (!m) throw new Error(`no model ${id}`);
  // The exact join from src/lib/images/generate.ts:305-306.
  const positive = [m.qualityPrefix, "1girl, hands raised, open palms"].filter(Boolean).join(", ");
  const negative = [m.negativeDefault, ""].filter(Boolean).join(", ");
  try {
    await renderImage(m.backend.provider, "sk_fake_never_sent", {
      checkpoint: m.backend.checkpoint, prompt: positive, negative,
      width: m.backend.params.width, height: m.backend.params.height,
      steps: m.backend.params.steps, guidance: m.backend.params.guidance,
      sampler: m.backend.params.sampler, seed: 101,
    }, 5000);
  } catch (e) {
    if (e instanceof Captured) return JSON.parse(e.body).request;
    throw e;
  }
  throw new Error("fetch was not called — is CHAR_FAKE_IMAGE set?");
}

let fails = 0;
const check = (ok: boolean, msg: string) => { console.log(`${ok ? "\x1b[32m✓\x1b[0m" : "\x1b[31m✗\x1b[0m"} ${msg}`); if (!ok) fails++; };

for (const id of [...PONY, ...ILL]) {
  const req = await wireBody(id);
  const neg = req.negative_prompt;
  const missing = ANATOMY.filter((t) => !neg.split(", ").includes(t));
  check(missing.length === 0, `${id.padEnd(15)} wire negative_prompt carries all 12 anatomy tokens${missing.length ? ` — MISSING: ${missing.join(", ")}` : ""}`);
  // No token duplicated (the Illustrious rows already had signature/watermark).
  const toks = neg.split(", ");
  const dupes = toks.filter((t, i) => toks.indexOf(t) !== i);
  check(dupes.length === 0, `${id.padEnd(15)} no duplicated negative token${dupes.length ? ` — DUPES: ${[...new Set(dupes)].join(", ")}` : ""}`);
}
for (const id of UNTOUCHED) {
  const req = await wireBody(id);
  check(!req.negative_prompt.includes("fused fingers"), `${id.padEnd(15)} UNCHANGED (no I2 append)`);
}
console.log(fails === 0 ? "\n\x1b[32mALL PASS\x1b[0m" : `\n\x1b[31m${fails} FAILED\x1b[0m`);
globalThis.fetch = realFetch;
await pgPool.end();
process.exitCode = fails === 0 ? 0 : 1;
