// Local PostHog sink for verifying the analytics layers WITHOUT a real PostHog
// project: point NEXT_PUBLIC_POSTHOG_HOST at this server and every SDK request
// lands here — capture events (/e/), replay snapshots (/s/), and the remote
// config the SDK needs to arm recording. Each decoded payload is appended as
// one JSON line to the log file, so a verification pass can grep for
// $autocapture / data-attrs / the activity super-property, and prove masked
// replay payloads contain no chat text.
//
//   node scripts/posthog-sink.mjs [port] [logfile]
//
// Dev-only tooling — never part of the app or deploy.

import { createServer } from "node:http";
import { appendFileSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createRequire } from "node:module";

const PORT = Number(process.argv[2] ?? 3999);
const LOG = process.argv[3] ?? "/tmp/posthog-sink.log";
const require = createRequire(import.meta.url);

function decodeBody(buf, req) {
  // gzip magic (the SDK compresses when the config allows it)
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    try {
      buf = gunzipSync(buf);
    } catch {
      /* log raw below */
    }
  }
  let text = buf.toString("utf8");
  // form-encoded `data=<base64>` (the SDK's no-compression wire form)
  if (text.startsWith("data=")) {
    try {
      text = Buffer.from(decodeURIComponent(text.slice(5)), "base64").toString("utf8");
    } catch {
      /* keep raw */
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    return { _raw: text.slice(0, 5000), _url: req.url };
  }
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  if (req.method === "OPTIONS") {
    res.writeHead(200).end();
    return;
  }

  // Remote-config script (posthog-js ≥1.375 loads /array/<key>/config.js as a
  // <script> and stalls its whole event queue if it errors): hand back a valid
  // assignment. The JSON twin (/array/<key>/config) mirrors it.
  const REMOTE_CONFIG = {
    supportedCompression: [],
    autocapture_opt_out: false,
    hasFeatureFlags: true,
    sessionRecording: { endpoint: "/s/" },
    captureDeadClicks: false,
    capturePerformance: false,
  };
  const arrayMatch = url.pathname.match(/^\/array\/([^/]+)\/config(\.js)?$/);
  if (arrayMatch) {
    if (arrayMatch[2]) {
      res.writeHead(200, { "Content-Type": "application/javascript" });
      res.end(
        `window._POSTHOG_REMOTE_CONFIG = window._POSTHOG_REMOTE_CONFIG || {};` +
          `window._POSTHOG_REMOTE_CONFIG[${JSON.stringify(arrayMatch[1])}] = ` +
          `{ config: ${JSON.stringify(REMOTE_CONFIG)}, siteApps: [] };`
      );
    } else {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(REMOTE_CONFIG));
    }
    return;
  }

  // Remote config (new SDKs hit /flags, older /decide): recording armed, no
  // compression so payloads stay readable, no sampling override.
  if (url.pathname.startsWith("/flags") || url.pathname.startsWith("/decide")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        sessionRecording: { endpoint: "/s/" },
        supportedCompression: [],
        autocapture_opt_out: false,
        featureFlags: {},
        flags: {},
        status: "ok",
        requestId: "00000000-0000-0000-0000-000000000000",
        errorsWhileComputingFlags: false,
      })
    );
    return;
  }

  // The lazily-loaded SDK chunks (recorder etc.) — serve from the installed package.
  if (url.pathname.startsWith("/static/")) {
    const name = url.pathname.slice("/static/".length).replace(/[^A-Za-z0-9.\-]/g, "");
    try {
      const file = require.resolve(`posthog-js/dist/${name}`);
      res.writeHead(200, { "Content-Type": "application/javascript" });
      res.end(readFileSync(file));
    } catch {
      res.writeHead(404).end();
    }
    return;
  }

  if (req.method === "POST") {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const payload = decodeBody(Buffer.concat(chunks), req);
      const events = Array.isArray(payload) ? payload : [payload];
      for (const e of events) {
        appendFileSync(LOG, JSON.stringify({ path: url.pathname, ...e }) + "\n");
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"status": 1}');
    });
    return;
  }

  res.writeHead(200).end("posthog-sink");
});

server.listen(PORT, () => {
  console.log(`posthog-sink on :${PORT} → ${LOG}`);
});
