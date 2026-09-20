// Safety-critical block-policy config (audit item #5). The categories a card
// import is hard-blocked over (CSAM etc.) live in a file a T&S owner can edit
// WITHOUT a TypeScript deploy — imitating char-catalog.ts: loaded once, memoized,
// and validated LOUD on load.
//
// FAIL CLOSED / LOUD. Unlike the moderation call itself (which fails OPEN on
// infra errors — no connection, classifier error), a missing/malformed/EMPTY
// policy THROWS. A safety policy that silently became empty would classify every
// card against nothing while still looking like it moderated — the exact silent
// failure this must never allow. card-moderation.ts loads the policy OUTSIDE its
// fail-open try/catch, so a misconfiguration blocks imports loudly rather than
// waving them through.
//
// Server-only (reads the filesystem). NOT re-exported from prompts/index.ts, so a
// client import of that barrel can never pull `fs` in.

import { readFileSync } from "fs";
import yaml from "js-yaml";

import { moderationPolicyPath } from "@/lib/moderation-config";

/** Resolved per-load (not memoized as a module const) so the test seam can point
 *  CHAR_MODERATION_POLICY at a fixture and re-load via __resetModerationPolicyCache. */
function configPath(): string {
  // MANDATORY since 2026-09-19 — there is no built-in default any more (the
  // moderation posture is never implied; lib/moderation-config.ts). Every env
  // file states the path: `config/moderation-policy.yaml` is the IMAGE-BUNDLED
  // copy that always ships, or point it at the mounted data/ volume (e.g.
  // data/moderation-policy.yaml) for no-redeploy edits. A relative value
  // resolves against cwd, exactly as the old default did.
  return moderationPolicyPath();
}

/** The validated, non-empty list of hard-block categories. */
let cache: readonly string[] | null = null;

function validateCategories(raw: unknown, source: string): readonly string[] {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(
      `Moderation policy ${source} is malformed: expected a YAML mapping with a \`categories\` list`
    );
  }
  // `version` is intentionally NOT validated here — it is advisory forward-compat
  // metadata for a future schema change, not a gate. Only `categories` is load-bearing.
  const categories = (raw as { categories?: unknown }).categories;
  if (!Array.isArray(categories)) {
    throw new Error(
      `Moderation policy ${source} is malformed: \`categories\` must be a list of strings`
    );
  }
  if (categories.length === 0) {
    throw new Error(
      `Moderation policy ${source} has an EMPTY \`categories\` list — refusing to moderate against nothing`
    );
  }
  const cleaned: string[] = [];
  for (const [i, c] of categories.entries()) {
    if (typeof c !== "string" || c.trim() === "") {
      throw new Error(
        `Moderation policy ${source} entry #${i} is not a non-empty string`
      );
    }
    cleaned.push(c);
  }
  return cleaned;
}

/**
 * Load + validate the hard-block category list. Memoized. Throws LOUD if the
 * config file is missing, unreadable, malformed, or would yield an empty policy.
 */
export function loadModerationPolicy(): readonly string[] {
  if (cache) return cache;
  const p = configPath();
  let text: string;
  try {
    text = readFileSync(p, "utf8");
  } catch (err) {
    throw new Error(
      `Moderation policy could not be read from ${p}: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
  let parsed: unknown;
  try {
    parsed = yaml.load(text);
  } catch (err) {
    throw new Error(
      `Moderation policy at ${p} is not valid YAML: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
  cache = validateCategories(parsed, `at ${p}`);
  return cache;
}

/**
 * The policy as the single "; "-joined string embedded in the classifier system
 * prompt. Byte-identical to the old `POLICY` const when the default file is used.
 */
export function moderationPolicyText(): string {
  return loadModerationPolicy().join("; ");
}

/** Test seam: clear the memo so a test can point CHAR_MODERATION_POLICY at a
 *  fixture (or restore the default) between cases. */
export function __resetModerationPolicyCache(): void {
  cache = null;
}
