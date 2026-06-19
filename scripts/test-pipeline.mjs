#!/usr/bin/env node
// test-pipeline — durable smoke test for the image stage of the rp-to-image
// pipeline. Boots the local Novita mock (scripts/novita-mock.mjs), pipes a
// promptgen-style "POSITIVE/NEGATIVE" blob into novita-image.mjs pointed at the
// mock, and asserts a valid PNG is written. Exercises the REAL client path —
// submit, poll loop, image download, file write, and the stdin prompt split —
// with no API key, no network, and no LLM cost. Exit 0 = pass, 1 = fail.
//
// Run: npm run test:pipeline   (or: node scripts/test-pipeline.mjs)

import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = 18099;
let failures = 0;

function check(label, cond) {
  console.log(`${cond ? "✓" : "✗"} ${label}`);
  if (!cond) failures++;
}

function run(script, args, env, input) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    if (input != null) child.stdin.write(input);
    child.stdin.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  console.log("── rp-to-image pipeline smoke test (mock Novita backend) ──");

  // 1. Boot the mock server.
  const mock = spawn(process.execPath, [path.join(SCRIPT_DIR, "novita-mock.mjs"), String(PORT)], {
    stdio: ["ignore", "ignore", "ignore"],
  });
  await sleep(700);

  const outFile = path.join(os.tmpdir(), `rp-pipeline-test-${process.pid}.png`);
  await fs.rm(outFile, { force: true });

  try {
    // 2. Pipe a promptgen-style blob into novita-image against the mock.
    const blob = "POSITIVE PROMPT:\na test subject, two figures, dramatic lighting\n\nNEGATIVE PROMPT:\nblurry, text, watermark\n";
    const res = await run(
      path.join(SCRIPT_DIR, "novita-image.mjs"),
      ["--model", "test-model.safetensors", "--out", outFile, "--width", "768", "--height", "1024"],
      { NOVITA_BASE_URL: `http://127.0.0.1:${PORT}`, NOVITA_API_KEY: "test-key" },
      blob
    );

    check("novita-image exits 0", res.code === 0);
    check("submitted a task", /submitted task/.test(res.stderr));
    check("polled to SUCCEED", /TASK_STATUS_SUCCEED/.test(res.stderr));
    check("reported a saved file", /✓ saved/.test(res.stderr));
    check("stdout prints the saved path", res.stdout.trim().endsWith(".png"));

    // 3. Assert a real, valid PNG landed on disk.
    const buf = await fs.readFile(outFile).catch(() => null);
    check("output file exists", buf != null);
    const pngMagic = buf && buf.length >= 8 &&
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    check("output file is a valid PNG", Boolean(pngMagic));

    if (res.code !== 0) {
      console.log("\n--- novita-image stderr ---\n" + res.stderr);
    }
  } finally {
    mock.kill();
    await fs.rm(outFile, { force: true });
  }

  console.log(failures === 0 ? "\nPASS — image stage works end-to-end." : `\nFAIL — ${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(`✗ ${err.stack || err.message || err}`);
  process.exit(1);
});
