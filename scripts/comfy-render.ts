// Render one image per volume checkpoint on the ComfyUI dev pod, through its
// HTTP API — the Phase 1 validation in runpod-image-generation.md §6: proves
// each (file, loader family, params) graph runs, saves the PNG + the exact
// workflow JSON it ran, and records cold/warm wall time (the COGS basis).
//
//   COMFY_URL=https://<pod-id>-8188.proxy.runpod.net \
//     node --import ./scripts/ts-register.mjs scripts/comfy-render.ts [--only name,name] [--seed 101]
//
// Sequential on purpose: one GPU, and the first render of a model is the cold
// checkpoint load we want measured separately from the warm one.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildComfyWorkflow } from "../src/lib/images/comfy-workflow.ts";
import { ROSTER, type RosterEntry } from "./comfy-roster.ts";

const BASE = process.env.COMFY_URL?.replace(/\/$/, "");
if (!BASE) {
  console.error("COMFY_URL is required (https://<pod-id>-8188.proxy.runpod.net)");
  process.exit(2);
}
const argv = process.argv.slice(2);
const onlyIdx = argv.indexOf("--only");
const only = onlyIdx >= 0 ? new Set((argv[onlyIdx + 1] ?? "").split(",")) : null;
const seedIdx = argv.indexOf("--seed");
const SEED = seedIdx >= 0 ? Number(argv[seedIdx + 1]) : 101;
const WIDTH = 832;
const HEIGHT = 1216;
/** Cold loads of a 12 GB file over the network volume can take minutes. */
const RENDER_TIMEOUT_MS = 10 * 60_000;

// ── ComfyUI HTTP API ─────────────────────────────────────────────────────────
interface HistoryEntry {
  status?: { completed?: boolean; status_str?: string; messages?: unknown[] };
  outputs?: Record<string, { images?: { filename: string; subfolder: string; type: string }[] }>;
}

async function render(entry: RosterEntry, outDir: string, seed: number): Promise<number> {
  const workflow = buildComfyWorkflow({
    model: entry.model,
    prompt: entry.prompt,
    negative: entry.negative,
    seed,
    width: WIDTH,
    height: HEIGHT,
    filenamePrefix: entry.name,
  });
  writeFileSync(path.join(outDir, `${entry.name}.workflow.json`), JSON.stringify(workflow, null, 2));

  const t0 = Date.now();
  const res = await fetch(`${BASE}/prompt`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: workflow, client_id: "char-comfy-render" }),
  });
  if (!res.ok) throw new Error(`POST /prompt ${res.status}: ${await res.text()}`);
  const { prompt_id } = (await res.json()) as { prompt_id: string };

  for (;;) {
    if (Date.now() - t0 > RENDER_TIMEOUT_MS) throw new Error("render timeout");
    await new Promise((r) => setTimeout(r, 1500));
    const h = (await (await fetch(`${BASE}/history/${prompt_id}`)).json()) as Record<string, HistoryEntry>;
    const entryH = h[prompt_id];
    if (!entryH) continue;
    if (entryH.status?.status_str === "error") {
      throw new Error(`execution error: ${JSON.stringify(entryH.status.messages).slice(0, 1500)}`);
    }
    const img = Object.values(entryH.outputs ?? {}).flatMap((o) => o.images ?? [])[0];
    if (!img) continue;
    const ms = Date.now() - t0;
    const q = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder, type: img.type });
    const bytes = new Uint8Array(await (await fetch(`${BASE}/view?${q}`)).arrayBuffer());
    writeFileSync(path.join(outDir, `${entry.name}.png`), bytes);
    return ms;
  }
}

const outDir = path.join(process.cwd(), "renders", "comfy", new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));
mkdirSync(outDir, { recursive: true });
const timings: Record<string, { coldMs?: number; warmMs?: number; error?: string }> = {};

for (const entry of ROSTER) {
  if (only && !only.has(entry.name)) continue;
  const t: (typeof timings)[string] = {};
  timings[entry.name] = t;
  try {
    t.coldMs = await render(entry, outDir, SEED);
    console.log(`${entry.name.padEnd(22)} cold ${(t.coldMs / 1000).toFixed(1)}s`);
    t.warmMs = await render(entry, outDir, SEED + 1);
    console.log(`${entry.name.padEnd(22)} warm ${(t.warmMs / 1000).toFixed(1)}s`);
  } catch (err) {
    t.error = err instanceof Error ? err.message : String(err);
    console.log(`${entry.name.padEnd(22)} FAILED ${t.error.slice(0, 300)}`);
  }
}
writeFileSync(path.join(outDir, "timings.json"), JSON.stringify({ seed: SEED, width: WIDTH, height: HEIGHT, timings }, null, 2));
console.log(`\n→ ${outDir}`);
