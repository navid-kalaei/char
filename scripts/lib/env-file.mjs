// Shared env-file reader for the deploy preflights (stripe / discord /
// glitchtip). One copy of the sops-aware read + KEY=VALUE parse — the two
// existing preflights each carried their own until a third consumer arrived
// (fragility rule 3: two sites may agree, a third copy gets extracted).
//
// Parse semantics match scripts/check-env.mjs: ignore comments/blanks, last
// write wins (like dotenv), strip surrounding quotes.

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

/** Parse KEY=VALUE lines (ignore comments/blanks; last write wins). */
export function parseEnv(raw) {
  const out = {};
  for (const line of raw.split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

/** Read an env file (a *.enc path is decrypted via sops) and parse it.
 *  Throws on an unreadable/undecryptable file — callers exit 1 on that. */
export function readEnvFile(path) {
  const raw = path.endsWith(".enc")
    ? execFileSync("sops", ["-d", "--input-type", "dotenv", "--output-type", "dotenv", path], {
        encoding: "utf8",
      })
    : readFileSync(path, "utf8");
  return parseEnv(raw);
}
