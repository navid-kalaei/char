// The visual-regression GATE (docs/testing/visual-regression.md §6, session 9a):
//
//   npm run test:visual                       # compare every capture with its baseline
//   npm run test:visual -- --grep "guest discover" --project=desktop --no-deps
//   npm run test:visual:update                # rewrite the baselines (container-only)
//
// The BROWSER runs in the pinned Linux Playwright image as a browser server;
// the tests and the app server stay on the host. Only rasterisation is
// OS-sensitive, so only the browser needs Linux; macOS node_modules (sharp is
// native) never enter the container; cookies and base URLs stay localhost.
// `--unsafe` is required: without it run-server silently DROPS the client's
// launch args, i.e. the raster flags in playwright.config.ts (measured 9a).
// The port is published on loopback only, because --unsafe accepts arbitrary
// launch options. A pre-set VISUAL_BROWSER_WS is used as-is (nothing started).
//
// Runs under scripts/ts-register.mjs so the pinned image tag comes from the
// ONE declaration in lib/visual-server.ts.

import { spawn, spawnSync } from "node:child_process";
import net from "node:net";

import { numEnv } from "../src/lib/env-flags.ts";
import { PINNED_BROWSER, VISUAL_BROWSER_CONTAINER, VISUAL_BROWSER_PORT, browserMemoryGiB } from "./lib/visual-server.ts";

const args = process.argv.slice(2);
const update = args.includes("--update");
const passthrough = args.filter((a) => a !== "--update");
/** `--workers=N` / `--workers N` on the command line, else `VISUAL_WORKERS`,
 *  else 1. Read here (not only by Playwright) so the browser container is
 *  sized for N Chromiums, and handed to the config as VISUAL_WORKERS. */
function workersArg() {
  const i = passthrough.findIndex((a) => a === "--workers" || a === "-j");
  const eq = passthrough.find((a) => /^--workers=/.test(a));
  const raw = i >= 0 ? passthrough[i + 1] : eq ? eq.slice("--workers=".length) : process.env.VISUAL_WORKERS;
  const n = numEnv(raw, 1);
  if (!Number.isInteger(n) || n < 1) throw new Error(`visual-gate: --workers must be a positive integer (got "${raw}")`);
  return n;
}
const WORKERS = workersArg();
const BOOT_TIMEOUT_MS = 180_000;

const docker = (...a) => spawnSync("docker", a, { encoding: "utf8" });

async function portOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port });
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });
}

async function startBrowserServer() {
  const port = VISUAL_BROWSER_PORT;
  if (await portOpen(port)) throw new Error(`visual-gate: something already listens on :${port} — stop it first`);
  // The image must already be local: `docker run` would otherwise pull, and a
  // pull consults the credential helper, which hangs in a headless session
  // (measured 9a: docker-credential-desktop with Docker Desktop not running).
  if (docker("image", "inspect", "--format", "ok", PINNED_BROWSER.image).status !== 0) {
    throw new Error(`visual-gate: pull the pinned image first — docker pull ${PINNED_BROWSER.image}`);
  }
  // A stale container from an aborted run: ONLY the program's own name (D11).
  docker("rm", "-f", VISUAL_BROWSER_CONTAINER);
  const run = docker(
    "run", "-d", "--rm", "--init", "--ipc=host",
    "--name", VISUAL_BROWSER_CONTAINER,
    // The VM is shared with the database and other projects' containers. If
    // memory runs out, the OOM killer takes THIS container first, never a
    // Postgres backend (measured 9a: a backend was killed mid-warm-up and the
    // database went into crash recovery), and the browser is capped.
    "--oom-score-adj", "1000", "--memory", `${browserMemoryGiB(WORKERS)}g`,
    "-p", `127.0.0.1:${port}:${port}`,
    "--user", "pwuser", "--workdir", "/home/pwuser",
    PINNED_BROWSER.image,
    "/bin/sh", "-c", `npx -y playwright@${PINNED_BROWSER.playwright} run-server --port ${port} --host 0.0.0.0 --unsafe`,
  );
  if (run.status !== 0) throw new Error(`visual-gate: docker run failed:\n${run.stderr}`);
  console.log(
    `Browser server: ${PINNED_BROWSER.image} (Chromium ${PINNED_BROWSER.chromium}) as ${VISUAL_BROWSER_CONTAINER} on :${port}, ${browserMemoryGiB(WORKERS)} GiB for ${WORKERS} worker(s)`,
  );
  // Readiness comes from the server's own "Listening on" line: docker-proxy
  // accepts the published port before anything listens behind it (a TCP probe
  // passed, then the WebSocket connect hung up — measured 9a).
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const logs = docker("logs", VISUAL_BROWSER_CONTAINER);
    if (/Listening on/.test(`${logs.stdout}${logs.stderr}`)) return `ws://127.0.0.1:${port}/`;
    const alive = docker("inspect", "-f", "{{.State.Running}}", VISUAL_BROWSER_CONTAINER).stdout.trim() === "true";
    if (!alive) throw new Error(`visual-gate: the browser container exited:\n${docker("logs", VISUAL_BROWSER_CONTAINER).stderr}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`visual-gate: the browser server never listened on :${port}\n${docker("logs", VISUAL_BROWSER_CONTAINER).stdout}`);
}

const ws = process.env.VISUAL_BROWSER_WS?.trim() || (await startBrowserServer());
try {
  const child = spawn(
    "npx",
    ["playwright", "test", "-c", "tests/visual/playwright.config.ts", ...(update ? ["--update-snapshots"] : []), ...passthrough],
    {
      stdio: "inherit",
      env: { ...process.env, VISUAL_GATE: "1", VISUAL_BROWSER_WS: ws, VISUAL_FUND_RAIL: "direct", VISUAL_WORKERS: String(WORKERS) },
    },
  );
  const code = await new Promise((resolve) => child.once("exit", (c) => resolve(c ?? 1)));
  process.exitCode = code;
} finally {
  if (!process.env.VISUAL_BROWSER_WS?.trim()) docker("rm", "-f", VISUAL_BROWSER_CONTAINER);
}
