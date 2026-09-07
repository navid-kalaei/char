// READ-ONLY audit: characters built before `visual.form` existed whose idea
// described a non-human being.
//
//   npm run audit:form
//
// Why: until 2026-09-06 the only field carrying "what kind of being is this"
// was the concept's three-value `gender` enum, which exists to feed the CLOSED
// booru subject anchor (1girl/1boy/1person). A "futa"/"angel"/"anthro" idea
// resolved to the nearest of the three and the trait was gone — the expansion
// writers see only the blueprint, so the drop was permanent. `visual.form` is
// the field that carries it now.
//
// This script does NOT fix anything, by owner decision: `creator_cast_member`
// .visual has exactly ONE writer (the blueprint stage, guarded so it can never
// overwrite an existing record), there is no edit route, and re-deriving a form
// would mean an LLM pass over users' own content. So this only LISTS candidates
// for the owner to judge and rebuild. No writes, no `--write` flag, no spend.
//
// The marker list lives in src/lib/images/visual-identity.ts and is SHARED with
// the runtime repair, so the census and the fix can never disagree about what
// counts as non-baseline.

import { ensureDatabaseUrl } from "./test-support.ts";
ensureDatabaseUrl();


async function main(): Promise<void> {
  const { pgPool } = await import("@/lib/auth/db");
  // ONE definition, shared with `repairBlueprintForm` (fragility rule 3): the
  // census and the repair must agree on what counts as non-baseline, or the
  // audit reports rows the repair would have fixed and vice versa.
  const { detectBodyForm } = await import("@/lib/images/visual-identity");
  const { db } = await import("@/db");
  const { creatorCastMember, creatorIdea } = await import("@/db/schema/creator");
  const { and, eq, isNotNull, sql } = await import("drizzle-orm");

  // A member with no `visual` never had a pinned record at all (pre-2026-09-06
  // build) — it renders from the legacy `look` line and is a different, older
  // problem. The candidates here are the ones with a pinned record that simply
  // has no form.
  const rows = await db
    .select({
      memberId: creatorCastMember.id,
      shortId: creatorCastMember.shortId,
      userId: creatorCastMember.userId,
      look: creatorCastMember.look,
      idea: creatorIdea.text,
    })
    .from(creatorCastMember)
    .innerJoin(creatorIdea, eq(creatorCastMember.ideaId, creatorIdea.id))
    .where(
      and(
        isNotNull(creatorCastMember.visual),
        sql`${creatorCastMember.visual}->>'form' IS NULL OR ${creatorCastMember.visual}->>'form' = ''`,
      ),
    );

  const hits = rows
    .map((r) => ({ ...r, matched: detectBodyForm(r.idea) }))
    .filter((r): r is (typeof rows)[number] & { matched: string } => r.matched !== null);

  console.log(`Scanned ${rows.length} pinned character(s) with no \`visual.form\`.`);
  console.log(`${hits.length} whose idea text mentions a non-human marker:\n`);
  for (const h of hits) {
    console.log(`  ${h.shortId}  (member ${h.memberId}, user ${h.userId})`);
    console.log(`    matched: ${h.matched}`);
    console.log(`    idea:    ${h.idea.replace(/\s+/g, " ").slice(0, 160)}`);
    if (h.look) console.log(`    look:    ${h.look.slice(0, 120)}`);
    console.log("");
  }
  if (hits.length > 0) {
    console.log("These predate `visual.form`. There is no in-place fix — rebuild the ones that matter.");
  }
  await pgPool.end();
}

await main();
