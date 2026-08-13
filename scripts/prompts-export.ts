// Export locally tuned prompts as diffs against the CODE seeds — the reverse
// leg of the prompt pipeline (docs/architecture/prompts.md §tuning workflow).
// Code (TASK_DEFS in src/lib/prompts/tasks.ts) is the source of truth that
// ships to staging/prod via boot syncPrompts; /admin/prompts edits live only
// in the local DB and are HELD by sync. This tool shows, per task, what your
// active admin-authored version changed vs. the code seed so you can re-express
// it in tasks.ts, then confirm with `npm run prompts:sync -- --dry-run` (the
// task should report as a no-op once the seed matches).
//
//   npm run prompts:export
//
// Read-only. Prints nothing (exit 0) when no admin-tuned task diverges.
//
// load-env MUST be the first import (populates DATABASE_URL before the pg Pool
// constructs eagerly at import time).
import "../src/db/load-env.ts";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { db } from "../src/db/index.ts";
import { llmPrompt } from "../src/db/schema/index.ts";
import { pgPool } from "../src/lib/auth/db.ts";
import { seedContentKey } from "../src/lib/prompts/prompt-store.ts";
import { LLM_TASKS, TASK_SEEDS } from "../src/lib/prompts/tasks.ts";

function unifiedDiff(seedTemplate: string, activeTemplate: string): string {
  const dir = mkdtempSync(join(tmpdir(), "prompts-export-"));
  try {
    const a = join(dir, "seed.txt");
    const b = join(dir, "active.txt");
    writeFileSync(a, seedTemplate.trim() + "\n");
    writeFileSync(b, activeTemplate.trim() + "\n");
    const r = spawnSync("diff", ["-u", "--label", "code seed", "--label", "db active", a, b], {
      encoding: "utf8",
    });
    return r.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("\x1b[33m⊘ SKIP\x1b[0m prompts:export — DATABASE_URL not set / .env not found");
    return;
  }

  let divergent = 0;
  for (const task of LLM_TASKS) {
    const seed = TASK_SEEDS[task];
    const rows = await db
      .select({
        version: llmPrompt.version,
        template: llmPrompt.template,
        model: llmPrompt.model,
        fallbackModels: llmPrompt.fallbackModels,
        createdBy: llmPrompt.createdBy,
      })
      .from(llmPrompt)
      .where(
        and(eq(llmPrompt.task, task), eq(llmPrompt.variant, "default"), eq(llmPrompt.active, true)),
      )
      .limit(1);
    const active = rows[0];
    if (!active) continue; // no active row — prompts:sync territory, not export's
    if (active.createdBy === null) continue; // code-authored: already the seed lineage
    if (
      seedContentKey(active.template, active.model, active.fallbackModels) ===
      seedContentKey(seed.template, seed.model, seed.fallbackModels)
    )
      continue; // admin re-applied the code seed by hand — nothing to promote

    divergent++;
    console.log(`\n\x1b[1m${task}\x1b[0m — active v${active.version} (admin ${active.createdBy}) vs code seed`);
    if (active.model !== seed.model) console.log(`  model: ${seed.model} → ${active.model}`);
    if (JSON.stringify(active.fallbackModels) !== JSON.stringify(seed.fallbackModels))
      console.log(`  fallbackModels: ${JSON.stringify(seed.fallbackModels)} → ${JSON.stringify(active.fallbackModels)}`);
    const diff = unifiedDiff(seed.template, active.template);
    if (diff) console.log(diff);
  }

  if (divergent === 0) {
    console.log("\x1b[32m✓\x1b[0m no admin-tuned task diverges from the code seeds.");
  } else {
    console.log(
      `\n${divergent} task(s) diverge. Templates in src/lib/prompts/tasks.ts are composed from shared fragments (CANON_RULE, closing(), IMAGE_PROMPT_*_RULES, …) — re-express the diff in the composed source rather than pasting the rendered text, then run \`npm run prompts:sync -- --dry-run\`: the task should report as a no-op once the seed matches.`,
    );
  }
}

main()
  .catch((err) => {
    console.error("[prompts:export] failed:", err);
    process.exitCode = 1;
  })
  .finally(() => pgPool.end());
