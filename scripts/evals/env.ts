// Side-effect env prelude for the eval runner — MUST be run.ts's FIRST import.
// Static imports are hoisted, and fixtures.ts transitively pulls @/db/index,
// whose pool captures DATABASE_URL at module init — so the dotenv load (and
// the --dry-run fake seams) have to land before any src module is evaluated.

import { loadEnvFile } from "../test-support.ts";

loadEnvFile(".env.local");

if (process.argv.includes("--dry-run")) {
  // Zero-spend plumbing mode: fake provider HTTP + in-process platform. The
  // canned reply is a VALID creator_build_profile JSON so the chargen contract
  // path exercises for real; memory/summariser tolerate it as free text.
  process.env.CHAR_FAKE_INFERENCE =
    process.env.CHAR_EVAL_FAKE_REPLY ??
    'prompt=800;completion=200;cost=0.001;reply={"description":"A quiet lighthouse keeper who logs every storm in a brass-bound ledger. She repairs the lamp by hand and trusts the sea more than the town.","personality":"Dry, methodical, warms slowly. She answers questions with tide tables and means it kindly."}';
  process.env.CHAR_PROMPT_PLATFORM = "fake";
}
