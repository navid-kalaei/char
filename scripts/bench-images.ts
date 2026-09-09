// bench-images — benchmark ComfyUI image generation on Runpod, on a dev POD or
// a throwaway SERVERLESS endpoint, on any GPU, with the images + per-render
// metrics written to a self-describing directory under renders/bench/ (git-
// ignored). The cost question it answers: does `priceMicroPerImage` cover what
// this GPU really costs per image (docs/operations/image-model-pricing.md)?
//
//   npm run bench:images -- gpus
//   npm run bench:images -- pod up --gpu "NVIDIA GeForce RTX 4090" [--cloud SECURE|COMMUNITY] [--cuda-any]
//   npm run bench:images -- flows list | flows pull [a,b] | flows push <file.api.json>...
//   npm run bench:images -- run --target pod --flows all --prompt "…" --repeat 3
//   npm run bench:images -- endpoint up --gpu ADA_24 [--max-workers 1] [--idle 60] [--refresh-worker]
//   npm run bench:images -- run --target serverless --flows catalog:realistic-v2,char-anime --seeds 101,202
//   npm run bench:images -- cost <run-dir>          # re-fetch the real Runpod bill into the summary
//   npm run bench:images -- pod down | endpoint down
//
// Flows are API-format ComfyUI workflows (`<flow>.api.json`, the UI's
// "Export (API)") stored in the volume's user workflows dir; `flows push`
// uploads them through a running pod, `flows pull` caches them locally so a
// serverless run needs no pod. `catalog:<rowId>` builds the exact production
// graph from data/image-models.yaml instead (scripts/comfy-roster.ts).
//
// ROLE (2026-09-09): this is the RUNPOD INFRA bench — GPU pools, throwaway
// endpoints, dev pods, volume flows, and the only place that re-fetches the
// real Runpod bill. Comparing PROVIDERS (Runpod vs Venice vs fal: latency
// p50/p95, error classes, quality, measured cost) is `npm run eval:images`
// (scripts/evals/images.ts), which renders through the production dispatcher;
// the two share `percentile()` from scripts/evals/scoring.ts.
//
// Self-contained: node builtins + zod + the pure workflow builder. No DB, no
// server. API key: RUNPOD_API_KEY → scripts/.env → ~/.runpod/config.toml.
// The production endpoint (PROD_ENDPOINT) can be benchmarked but never
// modified or deleted from here.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { buildComfyWorkflow, type ComfyNode, type ComfyWorkflow } from "../src/lib/images/comfy-workflow.ts";
import { assertNever } from "../src/lib/utils.ts";
import type { RosterEntry } from "./comfy-roster.ts";
import { percentile } from "./evals/scoring.ts";
import { loadEnvFile } from "./test-support.ts";

// ── constants ────────────────────────────────────────────────────────────────
const CTRL = "https://api.runpod.io/v2";
const INVOKE = "https://api.runpod.ai/v2";
const VOLUME_ID = "8ahghawy9z"; // char-vol, 80 GB, US-IL-1
const DATA_CENTER = "US-IL-1";
const POD_TEMPLATE = "cw3nka7d08"; // official ComfyUI pod template
const PROD_ENDPOINT = "w8ddcqzqh3trbw"; // char-images — READ-ONLY here
const WORKER_IMAGE = "runpod/worker-comfyui:5.10.0-base";
const BENCH_DIR = path.join(process.cwd(), "renders", "bench");
const FLOWS_DIR = path.join(BENCH_DIR, "_flows");
const STATE_FILE = path.join(BENCH_DIR, "state.json");
const REF_IMAGE_NAME = "bench-ref.png";
const REF_DENOISE = 0.65; // the Studio's ↪ Reference strength
const DEFAULT_TIMEOUT_S = 600;
const POD_READY_TIMEOUT_MS = 10 * 60_000;
const MICRO_PER_USD = 1_000_000;

// ── tiny cli / io helpers ────────────────────────────────────────────────────
const BOOL_FLAGS = new Set(["no-wait", "no-free", "stop", "refresh-worker", "cuda-any"]);
type Flags = Record<string, string | true>;

function parseArgs(argv: string[]): { pos: string[]; flags: Flags } {
  const pos: string[] = [];
  const flags: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === undefined) continue;
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    if (eq > 0) {
      flags[a.slice(2, eq)] = a.slice(eq + 1);
      continue;
    }
    const k = a.slice(2);
    const next = argv[i + 1];
    if (BOOL_FLAGS.has(k) || next === undefined || next.startsWith("--")) flags[k] = true;
    else {
      flags[k] = next;
      i++;
    }
  }
  return { pos, flags };
}
const str = (f: Flags, k: string): string | undefined => (typeof f[k] === "string" ? f[k] : undefined);
const num = (f: Flags, k: string, d: number): number => {
  const v = str(f, k);
  if (v === undefined) return d;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${k} must be a number, got "${v}"`);
  return n;
};
const has = (f: Flags, k: string): boolean => f[k] !== undefined;

function fail(msg: string): never {
  console.error(`✖ ${msg}`);
  process.exit(1);
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const slug = (s: string) =>
  s
    .replace(/^NVIDIA\s+/i, "")
    .replace(/GeForce\s+/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
/** Local wall-clock `2026-09-02T14-05` — the run dir sorts by when YOU ran it. */
const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}-${p(d.getMinutes())}`;
};
const usd = (micro: number | null | undefined) => (micro == null ? "—" : `$${(micro / MICRO_PER_USD).toFixed(4)}`);
const sec = (ms: number | null | undefined) => (ms == null ? "—" : `${(ms / 1000).toFixed(1)}s`);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function apiKey(): string {
  if (!process.env.RUNPOD_API_KEY) loadEnvFile("scripts/.env");
  if (process.env.RUNPOD_API_KEY) return process.env.RUNPOD_API_KEY;
  try {
    const toml = readFileSync(path.join(os.homedir(), ".runpod", "config.toml"), "utf8");
    const m = /^\s*apikey\s*=\s*['"]?([^'"\n]+)/m.exec(toml);
    if (m?.[1]) return m[1].trim();
  } catch {
    /* no runpodctl config */
  }
  return fail("no Runpod API key: set RUNPOD_API_KEY, put it in scripts/.env, or run `runpodctl config`");
}

// ── state (last pod / endpoint) ──────────────────────────────────────────────
const stateSchema = z.object({
  pod: z
    .object({
      id: z.string(),
      url: z.string(),
      gpu: z.string(),
      cloud: z.string(),
      rateHr: z.number().nullable(),
      createdAt: z.string(),
    })
    .optional(),
  endpoint: z
    .object({
      id: z.string(),
      pool: z.string(),
      rateHr: z.number().nullable(),
      maxWorkers: z.number(),
      refreshWorker: z.boolean(),
      jobs: z.number().default(0),
      createdAt: z.string(),
    })
    .optional(),
});
type State = z.infer<typeof stateSchema>;

function loadState(): State {
  if (!existsSync(STATE_FILE)) return {};
  const parsed = stateSchema.safeParse(JSON.parse(readFileSync(STATE_FILE, "utf8")));
  return parsed.success ? parsed.data : {};
}
function saveState(patch: Partial<State>): void {
  if (patch.endpoint?.id === PROD_ENDPOINT) throw new Error("refusing to record the production endpoint as the bench endpoint");
  mkdirSync(BENCH_DIR, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify({ ...loadState(), ...patch }, null, 2));
}

// ── http ─────────────────────────────────────────────────────────────────────
async function http<T>(
  schema: z.ZodType<T>,
  method: string,
  url: string,
  opts: { body?: unknown; auth?: boolean; timeoutMs?: number } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.auth !== false) headers.authorization = `Bearer ${apiKey()}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(url, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status}: ${text.slice(0, 600)}`);
  let json: unknown = null;
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`${method} ${url} → non-JSON body: ${text.slice(0, 200)}`);
    }
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`${method} ${url} → unexpected shape: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}\n${text.slice(0, 400)}`);
  }
  return parsed.data;
}

// ── runpod control plane ─────────────────────────────────────────────────────
const gpuSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  pool: z.string().nullable().optional(),
  memory: z.number().optional(),
  availability: z.string().optional(),
  price: z.object({ secure: z.number().optional(), community: z.number().optional(), serverless: z.number().optional() }).optional(),
  dataCenters: z.array(z.object({ id: z.string(), availability: z.string().optional() })).optional(),
});
type Gpu = z.infer<typeof gpuSchema>;
// The list may come bare or enveloped; accept both.
const gpuListSchema = z.union([z.array(gpuSchema), z.object({ gpus: z.array(gpuSchema) }), z.object({ items: z.array(gpuSchema) })]);

async function catalogGpus(product: "POD" | "SERVERLESS"): Promise<Gpu[]> {
  const r = await http(gpuListSchema, "GET", `${CTRL}/catalog/gpus?include=AVAILABILITY&product=${product}`);
  return Array.isArray(r) ? r : "gpus" in r ? r.gpus : r.items;
}
const dcAvail = (g: Gpu) => g.dataCenters?.find((d) => d.id === DATA_CENTER)?.availability ?? (g.dataCenters ? "NONE" : g.availability ?? "?");

const podSchema = z.object({
  id: z.string(),
  status: z.string().optional(),
  cost: z.number().optional(),
  gpu: z.unknown().optional(),
  runtime: z.unknown().nullable().optional(),
});
type Pod = z.infer<typeof podSchema>;
const podGet = (id: string) => http(podSchema, "GET", `${CTRL}/pods/${id}`);
const podUrl = (id: string) => `https://${id}-8188.proxy.runpod.net`;

async function podCreate(o: { gpu: string; cloud: string; cudaAny: boolean }): Promise<Pod> {
  const body: Record<string, unknown> = {
    name: `char-bench-${slug(o.gpu)}`,
    templateId: POD_TEMPLATE,
    gpu: { id: o.gpu, count: 1, ...(o.cudaAny ? { allowedCudaVersions: [] } : {}) },
    cloud: o.cloud,
    dataCenterIds: [DATA_CENTER],
    ports: ["8188/http", "22/tcp"],
    disk: 20,
    mounts: { network: [{ volumeId: VOLUME_ID, path: "/workspace" }] },
  };
  try {
    return await http(podSchema, "POST", `${CTRL}/pods`, { body });
  } catch (e) {
    // Template carries a persistent /workspace mount; if v2 refuses the
    // network-mount override, spread the template by hand instead.
    if (!(e instanceof Error) || !/400/.test(e.message)) throw e;
    console.warn(`  create with templateId refused (${e.message.slice(0, 160)}); retrying with the template spread inline`);
    const tpl = await http(
      z.object({ image: z.string(), ports: z.array(z.string()).optional(), env: z.record(z.string(), z.string()).optional(), startSsh: z.boolean().optional(), startJupyter: z.boolean().optional() }),
      "GET",
      `${CTRL}/templates/${POD_TEMPLATE}`,
    );
    const { templateId: _t, ...rest } = body;
    void _t;
    return http(podSchema, "POST", `${CTRL}/pods`, {
      body: { ...rest, image: tpl.image, env: tpl.env ?? {}, startSsh: tpl.startSsh ?? true, startJupyter: tpl.startJupyter ?? false },
    });
  }
}

async function podWaitReady(id: string): Promise<void> {
  const t0 = Date.now();
  let last = "";
  for (;;) {
    if (Date.now() - t0 > POD_READY_TIMEOUT_MS) throw new Error(`pod ${id} not ready after ${POD_READY_TIMEOUT_MS / 60000} min — it is STILL RUNNING and billing; \`pod down\` to stop`);
    const p = await podGet(id);
    const st = p.status ?? "?";
    if (st !== last) {
      console.log(`  pod ${st.toLowerCase()} (${Math.round((Date.now() - t0) / 1000)}s)`);
      last = st;
    }
    if (st === "RUNNING") {
      const code = await fetch(`${podUrl(id)}/system_stats`, { signal: AbortSignal.timeout(10_000) })
        .then((r) => r.status)
        .catch(() => 0);
      if (code === 200) return;
      console.log(`  comfyui ${code || "unreachable"} (${Math.round((Date.now() - t0) / 1000)}s)`);
    } else if (st === "EXITED" || st === "ERROR" || st === "TERMINATED") {
      throw new Error(`pod ${id} went ${st}`);
    }
    await sleep(10_000);
  }
}

const endpointSchema = z.object({ id: z.string(), name: z.string().optional(), workers: z.unknown().optional(), gpu: z.unknown().optional() });
async function endpointCreate(o: { pool: string; maxWorkers: number; idle: number; refreshWorker: boolean; timeoutS: number }) {
  return http(endpointSchema, "POST", `${CTRL}/serverless`, {
    body: {
      name: `char-bench-${slug(o.pool)}`,
      type: "QUEUE",
      image: WORKER_IMAGE,
      disk: 20,
      gpu: { pools: [o.pool], count: 1, minCudaVersion: "12.0" },
      workers: { min: 0, max: o.maxWorkers, idleTimeout: o.idle },
      scaling: { type: "QUEUE_DELAY", queueDelay: 4 },
      timeout: o.timeoutS * 1000,
      flashboot: "FLASHBOOT",
      networkVolumes: [VOLUME_ID],
      dataCenterIds: [DATA_CENTER],
      env: { COMFY_LOG_LEVEL: "INFO", ...(o.refreshWorker ? { REFRESH_WORKER: "true" } : {}) },
    },
  });
}
const healthSchema = z.object({ jobs: z.record(z.string(), z.number()).optional(), workers: z.record(z.string(), z.number()).optional() });
const endpointHealth = (id: string) => http(healthSchema, "GET", `${INVOKE}/${id}/health`);

function guardProd(id: string, what: string): void {
  if (id === PROD_ENDPOINT) fail(`${what} refused: ${id} is the PRODUCTION endpoint (char-images)`);
}

/** Sum the real Runpod bill for a resource since `sinceMs`. null = nothing posted yet. */
async function billingActual(kind: "serverless" | "pods", id: string, sinceMs: number): Promise<number | null> {
  // Shape (verified 2026-09-02): { metadata: { recordCount, … }, totals: { totalAmount, gpuAmount, … },
  // records: [{ startTime, endTime, totalAmount, … }] } — hourly buckets post after the hour closes.
  const rec = z.object({ startTime: z.string().optional(), endTime: z.string().optional(), totalAmount: z.number() });
  const shape = z.object({ records: z.array(rec).default([]), totals: z.object({ totalAmount: z.number() }).optional() });
  const param = kind === "serverless" ? "serverlessId" : "podId";
  try {
    const r = await http(shape, "GET", `${CTRL}/billing/${kind}?${param}=${id}&bucketSize=hour`);
    const inWindow = r.records.filter((x) => !x.endTime || Date.parse(x.endTime) >= sinceMs - 3_600_000);
    if (inWindow.length === 0) return null;
    return inWindow.reduce((a, x) => a + x.totalAmount, 0);
  } catch (e) {
    console.warn(`  billing fetch failed (${e instanceof Error ? e.message.slice(0, 200) : String(e)})`);
    return null;
  }
}

// ── comfyui pod http ─────────────────────────────────────────────────────────
const refSchema = z.tuple([z.string(), z.number()]);
const nodeSchema = z.object({
  class_type: z.string(),
  inputs: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), refSchema])),
  _meta: z.object({ title: z.string().optional() }).optional(),
});
const workflowSchema = z.record(z.string(), nodeSchema);
type BenchNode = ComfyNode & { _meta?: { title?: string } };
type BenchWorkflow = Record<string, BenchNode>;

function parseWorkflow(raw: string, where: string): BenchWorkflow {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error(`${where}: not JSON`);
  }
  const p = workflowSchema.safeParse(json);
  if (!p.success) {
    throw new Error(`${where}: not an API-format ComfyUI workflow (use the UI's "Export (API)", not "Save"): ${p.error.issues[0]?.path.join(".")} ${p.error.issues[0]?.message}`);
  }
  return p.data;
}
const userdataPath = (url: string, name: string) => `${url}/userdata/${encodeURIComponent(`workflows/${name}`)}`;

async function comfyList(url: string): Promise<string[]> {
  const res = await fetch(`${url}/userdata?dir=workflows`, { signal: AbortSignal.timeout(15_000) });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`GET /userdata → ${res.status}`);
  const p = z.array(z.string()).safeParse(await res.json());
  if (!p.success) throw new Error("GET /userdata: unexpected shape");
  return p.data;
}
async function comfyGet(url: string, name: string): Promise<string> {
  const res = await fetch(userdataPath(url, name), { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`GET /userdata/workflows/${name} → ${res.status}`);
  return res.text();
}
async function comfyPut(url: string, name: string, body: string): Promise<void> {
  const res = await fetch(userdataPath(url, name), { method: "POST", body, headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`POST /userdata/workflows/${name} → ${res.status}: ${(await res.text()).slice(0, 200)}`);
}
async function comfyFree(url: string): Promise<void> {
  await fetch(`${url}/free`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(60_000) });
}
async function comfyUpload(url: string, file: string): Promise<string> {
  const fd = new FormData();
  fd.set("image", new Blob([readFileSync(file)], { type: "image/png" }), REF_IMAGE_NAME);
  fd.set("overwrite", "true");
  const res = await fetch(`${url}/upload/image`, { method: "POST", body: fd, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`POST /upload/image → ${res.status}`);
  const p = z.object({ name: z.string() }).safeParse(await res.json());
  return p.success ? p.data.name : REF_IMAGE_NAME;
}

const historySchema = z.record(
  z.string(),
  z.object({
    status: z.object({ status_str: z.string().optional(), completed: z.boolean().optional(), messages: z.array(z.tuple([z.string(), z.record(z.string(), z.unknown())])).optional() }).optional(),
    outputs: z.record(z.string(), z.object({ images: z.array(z.object({ filename: z.string(), subfolder: z.string(), type: z.string() })).optional() })).optional(),
  }),
);
interface PodRender {
  bytes: Uint8Array;
  execMs: number | null;
  cached: boolean;
}
async function comfyRender(url: string, wf: ComfyWorkflow, timeoutMs: number): Promise<PodRender> {
  const res = await fetch(`${url}/prompt`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: wf, client_id: "char-bench" }), signal: AbortSignal.timeout(30_000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`POST /prompt → ${res.status}: ${text.slice(0, 600)}`);
  const q = z.object({ prompt_id: z.string() }).safeParse(JSON.parse(text));
  if (!q.success) throw new Error(`POST /prompt: ${text.slice(0, 300)}`);
  const id = q.data.prompt_id;
  const t0 = Date.now();
  for (;;) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`render timeout after ${timeoutMs / 1000}s`);
    await sleep(1500);
    const hr = await fetch(`${url}/history/${id}`, { signal: AbortSignal.timeout(15_000) });
    if (!hr.ok) continue;
    const h = historySchema.safeParse(await hr.json());
    const entry = h.success ? h.data[id] : undefined;
    if (!entry) continue;
    const msgs = entry.status?.messages ?? [];
    if (entry.status?.status_str === "error") {
      const err = msgs.find(([k]) => k === "execution_error")?.[1];
      throw new Error(`execution error: ${JSON.stringify(err ?? msgs).slice(0, 800)}`);
    }
    const img = Object.values(entry.outputs ?? {})
      .flatMap((o) => o.images ?? [])
      .find((i) => i.type === "output");
    if (!img) continue;
    const ts = (k: string) => {
      const v = msgs.find(([m]) => m === k)?.[1].timestamp;
      return typeof v === "number" ? v : null;
    };
    const start = ts("execution_start");
    const done = ts("execution_success");
    const cachedNodes = msgs.find(([m]) => m === "execution_cached")?.[1].nodes;
    const cached = Array.isArray(cachedNodes) && cachedNodes.length >= Object.keys(wf).length;
    const view = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder, type: img.type });
    const bytes = new Uint8Array(await (await fetch(`${url}/view?${view}`, { signal: AbortSignal.timeout(60_000) })).arrayBuffer());
    return { bytes, execMs: start != null && done != null ? done - start : null, cached };
  }
}

// ── serverless invoke ────────────────────────────────────────────────────────
const statusSchema = z.object({
  id: z.string().optional(),
  status: z.string(),
  delayTime: z.number().optional(),
  executionTime: z.number().optional(),
  workerId: z.string().optional(),
  output: z.object({ images: z.array(z.object({ data: z.string().optional(), type: z.string().optional() })).optional(), errors: z.unknown().optional() }).optional(),
  error: z.unknown().optional(),
});
interface ServerlessRender {
  bytes: Uint8Array | null;
  execMs: number | null;
  delayMs: number | null;
  workerId: string | null;
  status: string;
  error?: string;
}
const inflight = new Set<string>();
async function serverlessRender(ep: string, wf: ComfyWorkflow, images: { name: string; image: string }[] | undefined, timeoutMs: number): Promise<ServerlessRender> {
  const run = await http(z.object({ id: z.string() }), "POST", `${INVOKE}/${ep}/run`, {
    body: { input: { workflow: wf, ...(images ? { images } : {}) }, policy: { executionTimeout: timeoutMs } },
  });
  inflight.add(run.id);
  const t0 = Date.now();
  try {
    for (;;) {
      if (Date.now() - t0 > timeoutMs + 60_000) {
        await cancelJob(ep, run.id);
        throw new Error(`job ${run.id} timed out client-side`);
      }
      await sleep(2000);
      const s = await http(statusSchema, "GET", `${INVOKE}/${ep}/status/${run.id}`);
      if (s.status === "COMPLETED") {
        const data = s.output?.images?.find((i) => i.data)?.data;
        return {
          bytes: data ? new Uint8Array(Buffer.from(data.replace(/^data:[^,]*,/, ""), "base64")) : null,
          execMs: s.executionTime ?? null,
          delayMs: s.delayTime ?? null,
          workerId: s.workerId ?? null,
          status: s.status,
          error: data ? undefined : `no image in output: ${JSON.stringify(s.output?.errors ?? s.output).slice(0, 300)}`,
        };
      }
      if (s.status === "FAILED" || s.status === "CANCELLED" || s.status === "TIMED_OUT") {
        return { bytes: null, execMs: s.executionTime ?? null, delayMs: s.delayTime ?? null, workerId: s.workerId ?? null, status: s.status, error: JSON.stringify(s.error ?? s.output?.errors ?? s.status).slice(0, 600) };
      }
    }
  } finally {
    inflight.delete(run.id);
  }
}
const cancelJob = (ep: string, id: string) => http(z.unknown(), "POST", `${INVOKE}/${ep}/cancel/${id}`, { timeoutMs: 10_000 }).catch(() => undefined);

// ── flows ────────────────────────────────────────────────────────────────────
type Flow = { name: string; source: "volume"; graph: BenchWorkflow } | { name: string; source: "catalog"; row: RosterEntry };
const FLOW_SUFFIX = ".api.json";
const cachedFlows = () => (existsSync(FLOWS_DIR) ? readdirSync(FLOWS_DIR).filter((f) => f.endsWith(FLOW_SUFFIX)) : []);
const flowName = (file: string) => path.basename(file).replace(/\.api\.json$/, "");

async function rosterRow(id: string): Promise<RosterEntry> {
  const { loadRoster } = await import("./comfy-roster.ts"); // lazy: importing reads data/image-models.yaml
  const row = loadRoster().find((r) => r.name === id);
  if (!row) fail(`catalog:${id}: no such runpod row in data/image-models.yaml`);
  return row;
}

async function resolveFlows(spec: string, podUrl?: string): Promise<Flow[]> {
  let names: string[];
  if (spec === "all") {
    if (podUrl) await pullFlows(podUrl, []);
    names = cachedFlows().map(flowName);
    if (names.length === 0) fail(`no flows cached in ${FLOWS_DIR} — push some with \`flows push\` (pod up) or use --flows catalog:<row>`);
  } else names = spec.split(",").map((s) => s.trim()).filter(Boolean);
  const flows: Flow[] = [];
  for (const n of names) {
    if (n.startsWith("catalog:")) {
      flows.push({ name: n.slice("catalog:".length), source: "catalog", row: await rosterRow(n.slice("catalog:".length)) });
      continue;
    }
    const file = path.join(FLOWS_DIR, `${n}${FLOW_SUFFIX}`);
    if (!existsSync(file)) {
      if (!podUrl) fail(`unknown flow "${n}": not in ${FLOWS_DIR} and no pod to pull from (run \`flows pull ${n}\` with a pod up)`);
      await pullFlows(podUrl, [n]);
    }
    flows.push({ name: n, source: "volume", graph: parseWorkflow(readFileSync(file, "utf8"), file) });
  }
  return flows;
}

async function pullFlows(podUrl: string, names: string[]): Promise<string[]> {
  const onVolume = (await comfyList(podUrl)).filter((f) => f.endsWith(FLOW_SUFFIX));
  const wanted = names.length ? names.map((n) => `${n}${FLOW_SUFFIX}`) : onVolume;
  mkdirSync(FLOWS_DIR, { recursive: true });
  const pulled: string[] = [];
  for (const f of wanted) {
    if (!onVolume.includes(f)) fail(`flow ${flowName(f)} is not on the volume (have: ${onVolume.map(flowName).join(", ") || "none"})`);
    const raw = await comfyGet(podUrl, f);
    parseWorkflow(raw, `volume:${f}`);
    writeFileSync(path.join(FLOWS_DIR, f), raw);
    pulled.push(flowName(f));
  }
  return pulled;
}

interface Inject {
  prompt?: string;
  negative?: string;
  seed: number;
  size?: { width: number; height: number };
  reference?: string;
  prefix: string;
}
const isRef = (v: unknown): v is [string, number] => Array.isArray(v) && typeof v[0] === "string";

function injectGraph(src: BenchWorkflow, o: Inject, flow: string): BenchWorkflow {
  const wf: BenchWorkflow = structuredClone(src);
  const nodes = Object.entries(wf);
  for (const [, n] of nodes) {
    if ("seed" in n.inputs) n.inputs.seed = o.seed;
    if ("noise_seed" in n.inputs) n.inputs.noise_seed = o.seed;
    if (n.class_type === "SaveImage") n.inputs.filename_prefix = o.prefix;
    if (o.size && n.class_type.startsWith("Empty") && typeof n.inputs.width === "number") {
      n.inputs.width = o.size.width;
      n.inputs.height = o.size.height;
    }
  }
  const setText = (role: "positive" | "negative", text: string) => {
    const targets = new Set<string>();
    for (const [, n] of nodes) {
      const r = n.inputs[role];
      if (isRef(r) && wf[r[0]]?.class_type.startsWith("CLIPTextEncode")) targets.add(r[0]);
    }
    if (targets.size === 0) {
      for (const [id, n] of nodes) if (n.class_type.startsWith("CLIPTextEncode") && new RegExp(role, "i").test(n._meta?.title ?? "")) targets.add(id);
    }
    if (targets.size === 0) fail(`flow ${flow}: no ${role} CLIPTextEncode node found — cannot apply --${role === "positive" ? "prompt" : "negative"}`);
    for (const id of targets) {
      const n = wf[id];
      if (!n) continue;
      if (n.class_type === "CLIPTextEncodeSDXL") {
        n.inputs.text_g = text;
        n.inputs.text_l = text;
      } else n.inputs.text = text;
    }
  };
  if (o.prompt !== undefined) setText("positive", o.prompt);
  if (o.negative !== undefined) setText("negative", o.negative);
  if (o.reference !== undefined) {
    const load = nodes.find(([, n]) => n.class_type === "LoadImage")?.[1];
    if (!load) fail(`flow ${flow} has no LoadImage node — --reference needs an img2img flow`);
    load.inputs.image = o.reference;
  }
  return wf;
}

function graphFor(flow: Flow, o: Inject): ComfyWorkflow {
  switch (flow.source) {
    case "volume":
      return injectGraph(flow.graph, o, flow.name);
    case "catalog":
      return buildComfyWorkflow({
        model: flow.row.model,
        prompt: o.prompt ?? flow.row.prompt,
        negative: o.negative ?? flow.row.negative,
        seed: o.seed,
        width: o.size?.width ?? flow.row.width,
        height: o.size?.height ?? flow.row.height,
        ...(o.reference ? { init: { imageName: o.reference, denoise: REF_DENOISE } } : {}),
        filenamePrefix: o.prefix,
      });
    default:
      return assertNever(flow);
  }
}

// ── run ──────────────────────────────────────────────────────────────────────
interface Metric {
  flow: string;
  source: Flow["source"];
  promptIdx: number;
  seed: number;
  attempt: number;
  phase: "boot" | "cold" | "warm";
  cached: boolean;
  clientMs: number;
  execMs: number | null;
  delayMs: number | null;
  workerId: string | null;
  status: string;
  error: string | null;
  estCostLowMicro: number | null;
  estCostHighMicro: number | null;
  file: string | null;
}
interface Manifest {
  argv: string[];
  target: { kind: "pod" | "serverless"; id: string; url?: string; gpu?: string; pool?: string; cloud?: string; rateHr: number | null; refreshWorker?: boolean };
  flows: { name: string; source: Flow["source"]; priceMicroPerImage?: number; costMicroPerImage?: number | null }[];
  prompts: string[];
  negative: string | null;
  seeds: number[];
  size: { width: number; height: number } | null;
  reference: string | null;
  startedAt: string;
  finishedAt: string | null;
  actualCostUsd: number | null;
  actualCostFetchedAt: string | null;
  interrupted?: boolean;
}

const microOf = (ms: number | null, rateHr: number | null) => (ms == null || rateHr == null ? null : Math.round((ms / 1000) * (rateHr / 3600) * MICRO_PER_USD));

function writeSummary(dir: string, m: Manifest, metrics: Metric[]): void {
  const t = m.target;
  const okAll = metrics.filter((x) => x.status === "ok" && !x.cached);
  const lines: string[] = [
    `# bench ${path.basename(dir)}`,
    "",
    `- target: **${t.kind}** \`${t.id}\` · ${t.gpu ?? t.pool ?? "?"}${t.cloud ? ` (${t.cloud.toLowerCase()})` : ""} · rate ${t.rateHr == null ? "unknown" : `$${t.rateHr}/hr`}${t.refreshWorker ? " · REFRESH_WORKER (every render cold)" : ""}`,
    `- prompts: ${m.prompts.length} · seeds: ${m.seeds.join(", ")} · size: ${m.size ? `${m.size.width}x${m.size.height}` : "flow default"}${m.reference ? ` · reference: ${m.reference}` : ""}`,
    `- renders: ${metrics.length} · ok: ${metrics.filter((x) => x.status === "ok").length} · cached (excluded from timings): ${metrics.filter((x) => x.cached).length} · failed: ${metrics.filter((x) => x.status !== "ok").length}`,
    `- started ${m.startedAt}${m.finishedAt ? ` · finished ${m.finishedAt}` : " · (incomplete)"}`,
    `- actual Runpod bill: ${m.actualCostUsd == null ? "pending — run `bench:images cost <dir>` once the hourly billing bucket has closed" : `$${m.actualCostUsd.toFixed(4)} → ${usd(Math.round((m.actualCostUsd * MICRO_PER_USD) / Math.max(1, okAll.length)))}/image over ${okAll.length} ok renders`}`,
    ...(m.interrupted ? ["- **interrupted** (Ctrl-C) — partial run"] : []),
    "",
    t.kind === "serverless"
      ? "cost/img low = executionTime × rate (lower bound); high = (delayTime + executionTime) × rate (upper bound; boot pulls inflate it). Both model GPU time only — Runpod's bill adds a feeAmount (~1/3 of the total on the prod endpoint's 2026-09-02 buckets), so trust the actual line for pricing. cold = first render of a flow on a worker (checkpoint load or swap), warm = checkpoint already resident."
      : "cost/img = client wall time × pod $/hr (what an always-on box costs per image). cold = first render of a flow after `/free` (a file already in the pod's page cache reloads faster than a first read off the volume).",
    "",
    "| flow | src | n | ok | cold | warm p50 | warm p95 | $/img low | $/img high | catalog price | catalog cost |",
    "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const f of m.flows) {
    const rows = metrics.filter((x) => x.flow === f.name);
    const ok = rows.filter((x) => x.status === "ok" && !x.cached);
    const exec = (xs: Metric[]) => xs.map((x) => x.execMs).filter((v): v is number => v != null);
    const cold = exec(ok.filter((x) => x.phase !== "warm"));
    const warm = exec(ok.filter((x) => x.phase === "warm"));
    lines.push(
      `| ${f.name} | ${f.source} | ${rows.length} | ${ok.length} | ${sec(percentile(cold, 50))} | ${sec(percentile(warm, 50))} | ${sec(percentile(warm, 95))} | ${usd(mean(ok.map((x) => x.estCostLowMicro).filter((v): v is number => v != null)))} | ${usd(mean(ok.map((x) => x.estCostHighMicro).filter((v): v is number => v != null)))} | ${f.priceMicroPerImage == null ? "—" : usd(f.priceMicroPerImage)} | ${f.costMicroPerImage == null ? "—" : usd(f.costMicroPerImage)} |`,
    );
  }
  const failed = metrics.filter((x) => x.status !== "ok");
  if (failed.length) {
    lines.push("", "## failures", "");
    for (const x of failed) lines.push(`- ${x.flow} p${x.promptIdx} s${x.seed}: ${x.status} — ${x.error ?? ""}`);
  }
  writeFileSync(path.join(dir, "summary.md"), lines.join("\n") + "\n");
}

function readRun(dir: string): { manifest: Manifest; metrics: Metric[] } {
  const manifest = JSON.parse(readFileSync(path.join(dir, "run.json"), "utf8")) as Manifest;
  const mf = path.join(dir, "metrics.jsonl");
  const metrics = existsSync(mf)
    ? readFileSync(mf, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Metric)
    : [];
  return { manifest, metrics };
}

async function cmdRun(flags: Flags, argv: string[]): Promise<void> {
  const target = str(flags, "target");
  if (target !== "pod" && target !== "serverless") fail("run needs --target pod|serverless");
  const state = loadState();
  const timeoutMs = num(flags, "timeout", DEFAULT_TIMEOUT_S) * 1000;

  // Target resolution
  let manifestTarget: Manifest["target"];
  let podUrlForFlows: string | undefined;
  if (target === "pod") {
    const id = str(flags, "pod") ?? state.pod?.id;
    if (!id) fail("no pod: `pod up --gpu …` first or pass --pod <id>");
    const url = podUrl(id);
    const p = await podGet(id).catch((e: unknown) => fail(`pod ${id}: ${e instanceof Error ? e.message : String(e)}`));
    if (p.status !== "RUNNING") fail(`pod ${id} is ${p.status ?? "?"}, not RUNNING`);
    const rateHr = num(flags, "rate-hr", p.cost ?? state.pod?.rateHr ?? NaN);
    manifestTarget = { kind: "pod", id, url, gpu: state.pod?.id === id ? state.pod.gpu : "unknown-gpu", cloud: state.pod?.id === id ? state.pod.cloud : undefined, rateHr: Number.isFinite(rateHr) ? rateHr : null };
    podUrlForFlows = url;
  } else {
    const id = str(flags, "endpoint") ?? state.endpoint?.id;
    if (!id) fail("no endpoint: `endpoint up --gpu <POOL>` first or pass --endpoint <id>");
    const own = state.endpoint?.id === id ? state.endpoint : undefined;
    const rateHr = num(flags, "rate-hr", own?.rateHr ?? NaN);
    manifestTarget = { kind: "serverless", id, pool: own?.pool ?? (id === PROD_ENDPOINT ? "ADA_24 (prod)" : "unknown-pool"), rateHr: Number.isFinite(rateHr) ? rateHr : null, refreshWorker: own?.refreshWorker };
    if (state.pod?.id) podUrlForFlows = podUrl(state.pod.id);
    const conc = num(flags, "concurrency", 1);
    if (own && conc > own.maxWorkers) console.warn(`  --concurrency ${conc} > max workers ${own.maxWorkers}: extra jobs only queue and inflate delayTime`);
  }
  if (manifestTarget.rateHr == null) console.warn("  no $/hr rate known for this target — cost columns will be empty (pass --rate-hr)");

  // Inputs
  const flows = await resolveFlows(str(flags, "flows") ?? fail("run needs --flows all|a,b|catalog:<row>"), podUrlForFlows);
  const promptFile = str(flags, "prompt-file");
  const prompts: (string | undefined)[] = promptFile
    ? readFileSync(promptFile, "utf8").split("\n").map((l) => l.trim()).filter(Boolean)
    : [str(flags, "prompt")];
  if (prompts.length === 0) fail(`${promptFile}: no prompts`);
  const negative = str(flags, "negative");
  const seeds = str(flags, "seeds")
    ? (str(flags, "seeds") ?? "").split(",").map((s) => Number(s.trim())).filter((n) => Number.isInteger(n))
    : Array.from({ length: num(flags, "repeat", 1) }, (_, i) => 101 * (i + 1));
  if (seeds.length === 0) fail("--seeds must be a comma list of integers");
  if (new Set(seeds).size !== seeds.length) fail("--seeds has duplicates — an identical graph is served from ComfyUI's cache, not rendered");
  const sizeStr = str(flags, "size");
  const sizeM = sizeStr ? /^(\d+)x(\d+)$/.exec(sizeStr) : null;
  if (sizeStr && !sizeM) fail("--size must look like 832x1216");
  const size = sizeM ? { width: Number(sizeM[1]), height: Number(sizeM[2]) } : undefined;
  const reference = str(flags, "reference");
  if (reference && !existsSync(reference)) fail(`--reference ${reference}: no such file`);
  if (target === "serverless" && manifestTarget.refreshWorker !== true && flows.length > 1) {
    console.warn("  note: >1 flow on one worker — a 38 GB worker can OOM after cycling several checkpoints; `endpoint up --refresh-worker` trades cold starts for a clean worker per job");
  }
  // Validate every graph BEFORE any spend (missing prompt node / LoadImage throws here).
  const probeRef = reference ? REF_IMAGE_NAME : undefined;
  for (const f of flows) graphFor(f, { prompt: prompts[0], negative, seed: seeds[0] ?? 101, size, reference: probeRef, prefix: `bench/${f.name}` });

  // Run dir
  const gpuSlug = manifestTarget.kind === "pod" ? `${slug(manifestTarget.gpu ?? "gpu")}-${(manifestTarget.cloud ?? "secure").toLowerCase()}` : slug(manifestTarget.pool ?? "pool");
  const flowsSpec = str(flags, "flows") ?? "all";
  let flowSlug = flowsSpec === "all" ? "all" : flows.map((f) => f.name).join("+");
  if (flowSlug.length > 60) flowSlug = `${flowSlug.slice(0, 57).replace(/\+[^+]*$/, "")}+${flows.length}flows`;
  const label = str(flags, "label");
  const dir = path.join(BENCH_DIR, `${stamp()}_${target === "pod" ? "pod" : "sls"}_${gpuSlug}_${flowSlug}${label ? `_${slug(label)}` : ""}`);
  mkdirSync(dir, { recursive: true });
  const manifest: Manifest = {
    argv,
    target: manifestTarget,
    flows: flows.map((f) => (f.source === "catalog" ? { name: f.name, source: f.source, priceMicroPerImage: f.row.priceMicroPerImage, costMicroPerImage: f.row.costMicroPerImage } : { name: f.name, source: f.source })),
    prompts: prompts.map((p) => p ?? "(flow's own prompt)"),
    negative: negative ?? null,
    seeds,
    size: size ?? null,
    reference: reference ?? null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    actualCostUsd: null,
    actualCostFetchedAt: null,
  };
  const flush = () => writeFileSync(path.join(dir, "run.json"), JSON.stringify(manifest, null, 2));
  flush();
  const metrics: Metric[] = [];
  const record = (x: Metric) => {
    metrics.push(x);
    appendFileSync(path.join(dir, "metrics.jsonl"), JSON.stringify(x) + "\n");
    console.log(`  ${x.status === "ok" ? "✔" : "✖"} ${x.flow} p${x.promptIdx} s${x.seed} ${x.phase}${x.cached ? " CACHED" : ""} client ${sec(x.clientMs)} exec ${sec(x.execMs)}${x.delayMs != null ? ` delay ${sec(x.delayMs)}` : ""} ${x.status === "ok" ? usd(x.estCostHighMicro ?? x.estCostLowMicro) : x.error ?? ""}`);
  };
  const finish = () => {
    manifest.finishedAt = new Date().toISOString();
    flush();
    writeSummary(dir, manifest, metrics);
    console.log(`\n→ ${dir}`);
  };
  let aborted = false;
  process.on("SIGINT", () => {
    if (aborted) process.exit(130);
    aborted = true;
    manifest.interrupted = true;
    console.log("\n  interrupted — cancelling in-flight jobs and writing the summary");
    void Promise.all([...inflight].map((id) => cancelJob(manifestTarget.id, id))).then(() => {
      finish();
      process.exit(130);
    });
  });

  // Plan: flow-major so cold/warm per flow is clean and checkpoint swaps are minimal.
  const plan = flows.flatMap((f) => prompts.flatMap((p, promptIdx) => seeds.map((seed, attempt) => ({ flow: f, prompt: p, promptIdx, seed, attempt }))));
  console.log(`\nbench ${target} ${manifestTarget.id} — ${flows.length} flow(s) × ${prompts.length} prompt(s) × ${seeds.length} seed(s) = ${plan.length} renders → ${path.basename(dir)}\n`);
  const rate = manifestTarget.rateHr;
  const savedGraphs = new Set<string>();
  const saveGraph = (name: string, wf: ComfyWorkflow) => {
    if (savedGraphs.has(name)) return;
    savedGraphs.add(name);
    writeFileSync(path.join(dir, `${name}.workflow.json`), JSON.stringify(wf, null, 2));
  };
  const outFile = (item: (typeof plan)[number]) => `${item.flow.name}__p${item.promptIdx}__s${item.seed}.png`;

  if (target === "pod") {
    const url = manifestTarget.url ?? "";
    const refName = reference ? await comfyUpload(url, reference) : undefined;
    const free = !has(flags, "no-free");
    let currentFlow = "";
    let coldDone = false;
    for (const item of plan) {
      if (aborted) break;
      if (item.flow.name !== currentFlow) {
        currentFlow = item.flow.name;
        coldDone = false;
        if (free) await comfyFree(url);
      }
      const wf = graphFor(item.flow, { prompt: item.prompt, negative, seed: item.seed, size, reference: refName, prefix: `bench/${item.flow.name}` });
      saveGraph(item.flow.name, wf);
      const t0 = Date.now();
      try {
        const r = await comfyRender(url, wf, timeoutMs);
        const clientMs = Date.now() - t0;
        const phase = coldDone ? "warm" : "cold";
        if (!r.cached) coldDone = true;
        const file = outFile(item);
        writeFileSync(path.join(dir, file), r.bytes);
        record({ flow: item.flow.name, source: item.flow.source, promptIdx: item.promptIdx, seed: item.seed, attempt: item.attempt, phase, cached: r.cached, clientMs, execMs: r.execMs, delayMs: null, workerId: null, status: "ok", error: null, estCostLowMicro: microOf(clientMs, rate), estCostHighMicro: microOf(clientMs, rate), file });
      } catch (e) {
        record({ flow: item.flow.name, source: item.flow.source, promptIdx: item.promptIdx, seed: item.seed, attempt: item.attempt, phase: coldDone ? "warm" : "cold", cached: false, clientMs: Date.now() - t0, execMs: null, delayMs: null, workerId: null, status: "failed", error: e instanceof Error ? e.message : String(e), estCostLowMicro: null, estCostHighMicro: null, file: null });
      }
    }
  } else {
    const ep = manifestTarget.id;
    const images = reference ? [{ name: REF_IMAGE_NAME, image: readFileSync(reference).toString("base64") }] : undefined;
    const seenWorkers = new Set<string>();
    const own = state.endpoint?.id === ep ? state.endpoint : undefined;
    let jobsSoFar = own?.jobs ?? 1; // unknown endpoint → never "boot"
    const conc = Math.max(1, num(flags, "concurrency", 1));
    let next = 0;
    const worker = async () => {
      while (!aborted) {
        const item = plan[next++];
        if (!item) return;
        const wf = graphFor(item.flow, { prompt: item.prompt, negative, seed: item.seed, size, reference: reference ? REF_IMAGE_NAME : undefined, prefix: `bench/${item.flow.name}` });
        saveGraph(item.flow.name, wf);
        const t0 = Date.now();
        const isFirstEver = jobsSoFar === 0;
        jobsSoFar++;
        try {
          const r = await serverlessRender(ep, wf, images, timeoutMs);
          const clientMs = Date.now() - t0;
          // warm = this worker has already rendered THIS flow (checkpoint resident);
          // a model swap on a live worker is a cold load, not a warm render.
          const key = `${r.workerId ?? "?"}:${item.flow.name}`;
          const phase = isFirstEver ? "boot" : seenWorkers.has(key) ? "warm" : "cold";
          seenWorkers.add(key);
          const ok = r.bytes !== null;
          const file = ok ? outFile(item) : null;
          if (ok && file && r.bytes) writeFileSync(path.join(dir, file), r.bytes);
          const billedMs = r.execMs == null ? null : r.execMs + (r.delayMs ?? 0);
          record({ flow: item.flow.name, source: item.flow.source, promptIdx: item.promptIdx, seed: item.seed, attempt: item.attempt, phase, cached: false, clientMs, execMs: r.execMs, delayMs: r.delayMs, workerId: r.workerId, status: ok ? "ok" : r.status.toLowerCase(), error: r.error ?? null, estCostLowMicro: microOf(r.execMs, rate), estCostHighMicro: microOf(billedMs, rate), file });
        } catch (e) {
          if (aborted) return;
          record({ flow: item.flow.name, source: item.flow.source, promptIdx: item.promptIdx, seed: item.seed, attempt: item.attempt, phase: "cold", cached: false, clientMs: Date.now() - t0, execMs: null, delayMs: null, workerId: null, status: "failed", error: e instanceof Error ? e.message : String(e), estCostLowMicro: null, estCostHighMicro: null, file: null });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(conc, plan.length) }, worker));
    if (own) saveState({ endpoint: { ...own, jobs: jobsSoFar } });
  }
  finish();
  if (manifestTarget.kind === "serverless" && manifestTarget.id !== PROD_ENDPOINT) console.log(`  actual bill: \`npm run bench:images -- cost ${path.relative(process.cwd(), dir)}\` in ~2 min`);
  if (target === "pod") console.log(`  the pod keeps billing ${manifestTarget.rateHr == null ? "" : `$${manifestTarget.rateHr}/hr `}until \`pod down\``);
}

async function cmdCost(dir: string | undefined): Promise<void> {
  if (!dir) fail("cost <run-dir>");
  const { manifest, metrics } = readRun(dir);
  const t = manifest.target;
  if (t.kind === "serverless" && t.id === PROD_ENDPOINT) fail("the production endpoint's bill mixes real traffic — no per-run actual available");
  const total = await billingActual(t.kind === "pod" ? "pods" : "serverless", t.id, Date.parse(manifest.startedAt));
  if (total == null) {
    console.log("  nothing posted for this resource yet (Runpod bills in HOURLY buckets that post after the hour closes — retry later)");
    return;
  }
  manifest.actualCostUsd = total;
  manifest.actualCostFetchedAt = new Date().toISOString();
  writeFileSync(path.join(dir, "run.json"), JSON.stringify(manifest, null, 2));
  writeSummary(dir, manifest, metrics);
  const ok = metrics.filter((x) => x.status === "ok" && !x.cached).length;
  console.log(`  actual: $${total.toFixed(4)} total → ${usd(Math.round((total * MICRO_PER_USD) / Math.max(1, ok)))}/image over ${ok} renders (note: the bucket is the whole resource since ${manifest.startedAt}; hourly granularity)`);
}

// ── commands ─────────────────────────────────────────────────────────────────
async function cmdGpus(): Promise<void> {
  const [pods, sls] = await Promise.all([catalogGpus("POD"), catalogGpus("SERVERLESS")]);
  const slsById = new Map(sls.map((g) => [g.id, g]));
  const rows = pods
    .map((g) => ({ g, s: slsById.get(g.id) }))
    .sort((a, b) => (a.g.price?.secure ?? 99) - (b.g.price?.secure ?? 99));
  console.log(`${"pod gpu id".padEnd(46)} ${"pool".padEnd(14)} ${"vram".padEnd(5)} ${"pod@" + DATA_CENTER}  ${"sls@" + DATA_CENTER}  secure  commun  serverless`);
  for (const { g, s } of rows) {
    console.log(
      `${g.id.padEnd(46)} ${(g.pool ?? "—").padEnd(14)} ${String(g.memory ?? "?").padEnd(5)} ${dcAvail(g).padEnd(10)}  ${(s ? dcAvail(s) : "—").padEnd(10)}  ${String(g.price?.secure ?? "—").padStart(6)}  ${String(g.price?.community ?? "—").padStart(6)}  ${String(s?.price?.serverless ?? g.price?.serverless ?? "—").padStart(6)}`,
    );
  }
  console.log("\n$/hr. Pods take the gpu id (`pod up --gpu \"<id>\"`), endpoints take the pool (`endpoint up --gpu <POOL>`).");
}

async function cmdPod(sub: string | undefined, flags: Flags): Promise<void> {
  const state = loadState();
  switch (sub) {
    case "up": {
      const gpu = str(flags, "gpu") ?? fail('pod up needs --gpu "<gpu id>" (see `gpus`)');
      const cloud = (str(flags, "cloud") ?? "SECURE").toUpperCase();
      if (cloud !== "SECURE" && cloud !== "COMMUNITY") fail("--cloud SECURE|COMMUNITY");
      if (state.pod) console.warn(`  note: state already has pod ${state.pod.id} (${state.pod.gpu}); it is NOT torn down by this command`);
      const cat = (await catalogGpus("POD")).find((g) => g.id === gpu);
      if (!cat) fail(`unknown gpu id "${gpu}" — pick one from \`gpus\``);
      const rateHr = (cloud === "SECURE" ? cat.price?.secure : cat.price?.community) ?? null;
      console.log(`creating pod: ${gpu} ${cloud.toLowerCase()} @ ${DATA_CENTER}, volume ${VOLUME_ID}, ${rateHr == null ? "rate unknown" : `$${rateHr}/hr`}`);
      const p = await podCreate({ gpu, cloud, cudaAny: has(flags, "cuda-any") });
      const url = podUrl(p.id);
      saveState({ pod: { id: p.id, url, gpu, cloud, rateHr: p.cost ?? rateHr, createdAt: new Date().toISOString() } });
      console.log(`  pod ${p.id} → ${url}`);
      if (has(flags, "no-wait")) return;
      await podWaitReady(p.id);
      const live = await podGet(p.id);
      if (live.cost != null) saveState({ pod: { id: p.id, url, gpu, cloud, rateHr: live.cost, createdAt: new Date().toISOString() } });
      console.log(`✔ ComfyUI ready at ${url} (${live.cost == null ? "" : `$${live.cost}/hr — `}\`pod down\` when finished)`);
      return;
    }
    case "status": {
      const id = str(flags, "pod") ?? state.pod?.id ?? fail("no pod in state");
      const p = await podGet(id);
      const code = await fetch(`${podUrl(id)}/system_stats`, { signal: AbortSignal.timeout(10_000) })
        .then((r) => r.status)
        .catch(() => 0);
      console.log(JSON.stringify({ id, status: p.status, costHr: p.cost, url: podUrl(id), comfyui: code === 200 ? "ready" : `http ${code || "unreachable"}` }, null, 2));
      return;
    }
    case "down": {
      const id = str(flags, "pod") ?? state.pod?.id ?? fail("no pod in state; pass --pod <id>");
      if (has(flags, "stop")) {
        await http(z.unknown(), "POST", `${CTRL}/pods/${id}/action`, { body: { action: "stop" } });
        console.log(`  pod ${id} stopped — its disk STILL BILLS until terminated (\`pod down\` without --stop)`);
      } else {
        await http(z.unknown(), "DELETE", `${CTRL}/pods/${id}`);
        console.log(`✔ pod ${id} terminated`);
        if (state.pod?.id === id) saveState({ pod: undefined });
      }
      return;
    }
    default:
      fail("pod up|status|down");
  }
}

async function cmdEndpoint(sub: string | undefined, flags: Flags): Promise<void> {
  const state = loadState();
  switch (sub) {
    case "up": {
      const pool = (str(flags, "gpu") ?? fail("endpoint up needs --gpu <POOL> (e.g. ADA_24, AMPERE_48 — see `gpus`)")).toUpperCase();
      const cat = (await catalogGpus("SERVERLESS")).find((g) => g.pool === pool);
      if (!cat) fail(`unknown serverless pool "${pool}" — pick a pool from \`gpus\``);
      if (state.endpoint) console.warn(`  note: state already has endpoint ${state.endpoint.id} (${state.endpoint.pool}); it is NOT torn down by this command`);
      const o = { pool, maxWorkers: Math.max(1, num(flags, "max-workers", 1)), idle: Math.max(1, num(flags, "idle", 60)), refreshWorker: has(flags, "refresh-worker"), timeoutS: num(flags, "timeout", DEFAULT_TIMEOUT_S) };
      const rateHr = cat.price?.serverless ?? null;
      console.log(`creating endpoint: pool ${pool} (${cat.id}) @ ${DATA_CENTER}, workers 0–${o.maxWorkers}, idle ${o.idle}s${o.refreshWorker ? ", REFRESH_WORKER" : ""}, ${rateHr == null ? "rate unknown" : `$${rateHr}/hr`}`);
      const ep = await endpointCreate(o);
      saveState({ endpoint: { id: ep.id, pool, rateHr, maxWorkers: o.maxWorkers, refreshWorker: o.refreshWorker, jobs: 0, createdAt: new Date().toISOString() } });
      for (let i = 0; i < 12; i++) {
        const h = await endpointHealth(ep.id).catch(() => null);
        if (h) break;
        await sleep(5000);
      }
      console.log(`✔ endpoint ${ep.id} ready (workers scale from 0; the first job pulls the ${WORKER_IMAGE} image — several minutes). \`endpoint down\` when finished.`);
      return;
    }
    case "status": {
      const id = str(flags, "endpoint") ?? state.endpoint?.id ?? fail("no endpoint in state");
      const [ep, h] = await Promise.all([http(endpointSchema, "GET", `${CTRL}/serverless/${id}`), endpointHealth(id)]);
      console.log(JSON.stringify({ id, name: ep.name, gpu: ep.gpu, workers: ep.workers, health: h }, null, 2));
      return;
    }
    case "down": {
      const id = str(flags, "endpoint") ?? state.endpoint?.id ?? fail("no endpoint in state; pass --endpoint <id>");
      guardProd(id, "endpoint down");
      await http(z.unknown(), "DELETE", `${CTRL}/serverless/${id}`);
      console.log(`✔ endpoint ${id} deleted`);
      if (state.endpoint?.id === id) saveState({ endpoint: undefined });
      return;
    }
    default:
      fail("endpoint up|status|down");
  }
}

async function cmdFlows(sub: string | undefined, args: string[], flags: Flags): Promise<void> {
  const state = loadState();
  const url = str(flags, "pod") ? podUrl(str(flags, "pod") ?? "") : state.pod?.url;
  switch (sub) {
    case "list": {
      const cached = new Set(cachedFlows().map(flowName));
      const onVolume = url ? await comfyList(url).catch((e: unknown) => (console.warn(`  volume unreachable: ${e instanceof Error ? e.message : String(e)}`), null)) : null;
      const api = new Set((onVolume ?? []).filter((f) => f.endsWith(FLOW_SUFFIX)).map(flowName));
      const uiOnly = (onVolume ?? []).filter((f) => f.endsWith(".json") && !f.endsWith(FLOW_SUFFIX)).map((f) => f.replace(/\.json$/, "")).filter((n) => !api.has(n));
      const all = [...new Set([...cached, ...api])].sort();
      console.log(`${"flow".padEnd(40)} cache  volume`);
      for (const n of all) console.log(`${n.padEnd(40)} ${cached.has(n) ? "  ✔  " : "     "}  ${onVolume ? (api.has(n) ? "✔" : "—") : "?"}`);
      if (all.length === 0) console.log("(none — export flows from the ComfyUI UI with \"Export (API)\" and `flows push` them)");
      if (uiOnly.length) console.log(`\nUI-format only on the volume (no .api.json twin — export them via "Export (API)" then push): ${uiOnly.join(", ")}`);
      if (!onVolume) console.log("(no pod up — volume column unknown; catalog:<row> flows need no export)");
      // Catalog rows are flows too (`--flows catalog:<row>`), and need no pod.
      try {
        const { loadRoster } = await import("./comfy-roster.ts");
        console.log(`\n${"catalog:<row>".padEnd(40)} family  checkpoint`);
        for (const r of loadRoster()) console.log(`catalog:${r.name.padEnd(32)} ${r.model.family.padEnd(7)} ${r.model.file}`);
      } catch (e) {
        console.log(`\n(catalog rows unavailable: ${e instanceof Error ? e.message.slice(0, 120) : String(e)})`);
      }
      return;
    }
    case "pull": {
      if (!url) fail("flows pull needs a running pod (`pod up`) — the volume is read through ComfyUI");
      const pulled = await pullFlows(url, (args[0] ?? "").split(",").map((s) => s.trim()).filter(Boolean));
      console.log(`✔ pulled ${pulled.length}: ${pulled.join(", ") || "(none on volume)"} → ${FLOWS_DIR}`);
      return;
    }
    case "push": {
      if (!url) fail("flows push needs a running pod (`pod up`) — the volume is written through ComfyUI");
      if (args.length === 0) fail("flows push <file.api.json>...");
      mkdirSync(FLOWS_DIR, { recursive: true });
      for (const file of args) {
        if (!file.endsWith(FLOW_SUFFIX)) fail(`${file}: flow files must be named <flow>${FLOW_SUFFIX}`);
        const raw = readFileSync(file, "utf8");
        parseWorkflow(raw, file);
        const name = path.basename(file);
        await comfyPut(url, name, raw);
        writeFileSync(path.join(FLOWS_DIR, name), raw);
        console.log(`✔ pushed ${flowName(name)}`);
      }
      return;
    }
    default:
      fail("flows list|pull [a,b]|push <file>...");
  }
}

/** What ComfyUI on the pod can load from the volume, per loader, cross-referenced with the catalog. */
async function cmdModels(flags: Flags): Promise<void> {
  const state = loadState();
  const url = str(flags, "pod") ? podUrl(str(flags, "pod") ?? "") : state.pod?.url;
  if (!url) fail("models needs a running pod (`pod up`) — the volume is read through ComfyUI's /object_info");
  const loaders: [string, string, string][] = [
    ["checkpoints", "CheckpointLoaderSimple", "ckpt_name"],
    ["diffusion_models", "UNETLoader", "unet_name"],
    ["text_encoders", "CLIPLoader", "clip_name"],
    ["vae", "VAELoader", "vae_name"],
    ["loras", "LoraLoader", "lora_name"],
  ];
  let rows: RosterEntry[] = [];
  try {
    rows = (await import("./comfy-roster.ts")).loadRoster();
  } catch {
    /* no catalog yaml — plain listing */
  }
  const usedBy = (file: string) => {
    const names = rows.filter((r) => r.model.file === file || r.model.textEncoder === file || r.model.vae === file).map((r) => `catalog:${r.name}`);
    return names.length ? `  ← ${names.join(", ")}` : "";
  };
  const optionsSchema = z.record(z.string(), z.object({ input: z.object({ required: z.record(z.string(), z.tuple([z.array(z.string())]).rest(z.unknown())) }) }));
  for (const [folder, cls, input] of loaders) {
    const res = await fetch(`${url}/object_info/${cls}`, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) {
      console.log(`${folder}: /object_info/${cls} → ${res.status}`);
      continue;
    }
    const p = optionsSchema.safeParse(await res.json());
    const files = p.success ? (p.data[cls]?.input.required[input]?.[0] ?? []) : [];
    console.log(`\nmodels/${folder} (${files.length})`);
    for (const f of files) console.log(`  ${f}${usedBy(f)}`);
  }
  console.log("");
}

const USAGE = `bench-images — Runpod image-generation benchmark (pods + serverless, any GPU)

  gpus
  pod up --gpu "<gpu id>" [--cloud SECURE|COMMUNITY] [--cuda-any] [--no-wait] | pod status | pod down [--stop]
  endpoint up --gpu <POOL> [--max-workers 1] [--idle 60] [--refresh-worker] [--timeout 600] | endpoint status | endpoint down
  flows list | flows pull [a,b] | flows push <file.api.json>...
  models [--pod <id>]                     # checkpoints / diffusion models / encoders / VAEs / LoRAs on the volume (pod up)
  run --target pod|serverless [--pod <id>] [--endpoint <id>] --flows all|a,b|catalog:<row>
      [--prompt "…" | --prompt-file f] [--negative "…"] [--seeds 101,202 | --repeat N] [--size WxH]
      [--reference img.png] [--concurrency N] [--timeout 600] [--no-free] [--rate-hr X] [--label slug]
  cost <run-dir>

Output: renders/bench/<stamp>_<pod|sls>_<gpu>_<flows>/ (run.json, metrics.jsonl, summary.md, images).`;

const COMMANDS = ["gpus", "pod", "endpoint", "flows", "models", "run", "cost"] as const;
type Command = (typeof COMMANDS)[number];

async function main(): Promise<void> {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  const cmd = pos[0];
  if (!cmd || !(COMMANDS as readonly string[]).includes(cmd)) {
    console.log(USAGE);
    process.exit(cmd ? 1 : 0);
  }
  switch (cmd as Command) {
    case "gpus":
      return cmdGpus();
    case "pod":
      return cmdPod(pos[1], flags);
    case "endpoint":
      return cmdEndpoint(pos[1], flags);
    case "flows":
      return cmdFlows(pos[1], pos.slice(2), flags);
    case "models":
      return cmdModels(flags);
    case "run":
      return cmdRun(flags, process.argv.slice(2));
    case "cost":
      return cmdCost(pos[1]);
    default:
      return assertNever(cmd as never);
  }
}

main().catch((e: unknown) => fail(e instanceof Error ? e.message : String(e)));
