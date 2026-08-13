// Second "replica" for the cross-replica catalog test (catalog-replica-tests.ts).
// A separate OS process with its OWN memory: it can only see the parent's admin
// edit through the SHARED Postgres doc (item #17), never an in-process reload
// signal. It loads char-catalog with CHAR_MODELS_RELOAD_TTL_MS=0 (every load
// re-probes the DB, so the test is deterministic without a 5s wait), and on each
// "read" command reports whether a model is present in the PUBLIC catalog
// (present ⇔ enabled + shown). It never calls reloadCharConfig — the whole point.
//
// Config arrives as JSON in argv[2]; results go back via process.send().

import { z } from "zod";
import { ensureDatabaseUrl } from "./test-support.ts";

ensureDatabaseUrl();

// argv is an external boundary (CLAUDE.md rule 4) — parse it, don't annotate it.
const CfgSchema = z.object({ modelId: z.string() });

async function main() {
  const cfg = CfgSchema.parse(JSON.parse(process.argv[2] ?? "{}"));
  const cat = await import("../src/lib/billing/char-catalog.ts");

  async function modelEnabled(): Promise<boolean> {
    // Fresh probe (TTL=0) → picks up the parent's DB write with no local reload.
    const pub = await cat.getPublicCatalog();
    return pub.some((m) => m.id === cfg.modelId);
  }

  process.send?.({ ready: true });
  process.on("message", async (m: unknown) => {
    const msg = m as { cmd?: string; n?: number };
    if (msg?.cmd === "read") {
      try {
        process.send?.({ read: msg.n, enabled: await modelEnabled() });
      } catch (err) {
        process.send?.({ read: msg.n, error: String(err) });
      }
    } else if (msg?.cmd === "bye") {
      process.exit(0);
    }
  });
}

main().catch((err) => {
  process.send?.({ fatal: String(err) });
  process.exit(1);
});
