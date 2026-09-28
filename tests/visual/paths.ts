// Where the visual crawl reads and writes — all under the gitignored .visual/
// (docs/testing/visual-regression.md §7). One place, so setup, specs and
// 5b's report agree.

import path from "node:path";

import type { State } from "./crawl.urls.ts";

const VISUAL = path.resolve(".visual");
export const CRAWL_DIR = path.join(VISUAL, "crawl");
/** The previous full run, rotated by global setup; 5b's report diffs the two. */
export const CRAWL_PREV_DIR = path.join(VISUAL, "crawl-prev");
export const AUTH_DIR = path.join(VISUAL, "auth");
/** The hydration proof's before/after shots. */
export const PROOF_DIR = path.join(VISUAL, "proof");

export const authFile = (state: State): string => path.join(AUTH_DIR, `${state}.json`);
