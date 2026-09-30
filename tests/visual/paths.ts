// Where the visual crawl reads and writes — all under the gitignored .visual/
// (docs/testing/visual-regression.md §7). One place, so setup, specs and
// 5b's report agree.

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

import type { CheckName } from "./checks.ts";
import type { State } from "./crawl.urls.ts";

const VISUAL = path.resolve(".visual");
export const VISUAL_DIR = VISUAL;
/** `VISUAL_CAPTURE_DIR` redirects capture() (PNGs, tiles, report) elsewhere —
 *  the real-content pass (6b) writes `.visual/real/`, never the crawl's dir. */
export const CRAWL_DIR = process.env.VISUAL_CAPTURE_DIR
  ? path.resolve(process.env.VISUAL_CAPTURE_DIR)
  : path.join(VISUAL, "crawl");
/** The previous full run, rotated by global setup; 5b's report diffs the two. */
export const CRAWL_PREV_DIR = path.join(VISUAL, "crawl-prev");
/** The flow specs' section (prompt 8): `<flow>/<state>--<viewport>.png` plus
 *  its own report.json, and the previous unfiltered run beside it. */
export const FLOWS_DIR = path.join(VISUAL, "flows");
export const FLOWS_PREV_DIR = path.join(VISUAL, "flows-prev");
export const AUTH_DIR = path.join(VISUAL, "auth");
/** The hydration proof's before/after shots. */
export const PROOF_DIR = path.join(VISUAL, "proof");

export const authFile = (state: State): string => path.join(AUTH_DIR, `${state}.json`);

// ── The gate's committed halves (session 9a, §7) ─────────────────────────────
/** The baselines' sibling: `<section>/<state>/<name>--<viewport>` → the flags
 *  that capture is known to carry (only non-empty entries are stored). */
export const KNOWN_FLAGS_PATH = path.resolve("tests", "visual", "known-flags.json");
const CHECK_NAMES = ["overflow", "console", "requests", "overlay", "targets", "navigation"] as const satisfies readonly CheckName[];
const knownFlagsSchema = z.record(z.string(), z.array(z.enum(CHECK_NAMES)));

export function readKnownFlags(): Record<string, CheckName[]> {
  if (!existsSync(KNOWN_FLAGS_PATH)) return {};
  return knownFlagsSchema.parse(JSON.parse(readFileSync(KNOWN_FLAGS_PATH, "utf8")));
}

/** `crawl/rich/chats--desktop`, `flows/studio/queued--phone`: the section is
 *  the capture dir's name under .visual/ (VISUAL_CAPTURE_DIR included). */
export function knownFlagsKey(root: string, state: string, name: string, viewport: string): string {
  return `${path.basename(root)}/${state}/${name}--${viewport}`;
}

/** `--update-snapshots` on the command line, for GLOBAL SETUP (the runner
 *  process, whose argv is the CLI's). Inside a test use
 *  `test.info().config.updateSnapshots` — a worker's argv is not the CLI's. */
export function isUpdateRun(argv: readonly string[] = process.argv): boolean {
  return argv.some((a) => a === "-u" || a === "--update-snapshots" || a.startsWith("--update-snapshots="));
}
