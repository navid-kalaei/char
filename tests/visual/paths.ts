// Where the visual crawl reads and writes — all under the gitignored .visual/
// (docs/testing/visual-regression.md §7). One place, so setup, specs and
// 5b's report agree.

import path from "node:path";

import type { State } from "./crawl.urls.ts";

const VISUAL = path.resolve(".visual");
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
