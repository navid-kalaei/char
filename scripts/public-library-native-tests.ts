// Integration tests for the Discover CATALOG (publish/clone/unpublish over the
// self-contained `published_character` table — NO public-library pseudo-account).
// The dedup win: N cloners of one public character = N pointers + ONE shared card.
// The resilience win: a catalog entry survives the publisher's account deletion —
// the whole reason this replaced the shared-account model. Needs DATABASE_URL.
//
//   npm run test:public-library-native

import { ensureDatabaseUrl, setTestModerationConfig, wipeUsers } from "./test-support.ts";
import { isPublicId } from "../src/lib/short-id.ts";
import { emptyCharacterCard } from "../src/lib/characters/character-card.ts";
ensureDatabaseUrl();

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

const ADMIN = "publib-test-admin";
const USER_A = "publib-test-user-a";
const USER_B = "publib-test-user-b";
// A third chatter, needed only to clear the k=3 privacy floor in the ranking
// block. It MUST be in USERS: it never signs up, so nothing else would ever
// delete its usage rows and `test:db-residue` fails on the leak.
const USER_C = "publib-test-user-c";
const USERS = [ADMIN, USER_A, USER_B, USER_C];

// revalidateTag throws outside a Next request; the catalog write happens before
// it, so tolerate the throw and assert the resulting state.
async function tolerant<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

// Slice 5a routed the admin publish through the one publish core, so it now runs
// the §10.1 screen like every other publish path. This suite is about catalog
// mechanics, not moderation, so it takes the fake seam (NODE_ENV stays
// non-production); the screen's own behaviour is covered by test:character-publish.
process.env.CHAR_FAKE_INFERENCE ??= "prompt=1;completion=1;cost=0;reply=test";
// An in-process suite inherits no moderation posture (ensureDatabaseUrl is
// deliberately narrow), and every moderation setting is mandatory — without
// this the publish screen threw on the unset CHAR_PUBLISH_SCREEN and every
// publish below came back 503 "temporarily unavailable". Shipping posture
// (screens on); the fake seam above makes the screen an instant `allow`.
setTestModerationConfig();

/** Set once main() has its pool — lets the crash handler still clean up, so a
 *  thrown check never strands rows for test:db-residue to find. */
let cleanup: (() => Promise<void>) | null = null;

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const { createCharacterCard, getCharacterById } = await import("../src/lib/characters/characters.ts");
  const { clonePublicCharacter: cloneRaw, publishCharacter, listPublishedSourceIds } =
    await import("../src/lib/characters/public-library.ts");
  // The clone door answers a result union (a paid character can be `locked`);
  // these assertions only care about "a lineage, or nothing".
  const clonePublicCharacter = async (...args: Parameters<typeof cloneRaw>) => {
    const r = await cloneRaw(...args);
    return r.ok ? r : null;
  };
  const { archivePublishedByPublicId, getCatalogEntry, isCardPublished, listCatalog } =
    await import("../src/lib/characters/published-catalog.ts");
  const { getCard, listOwned } = await import("../src/lib/characters/character-store.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");

  async function clearCatalog(): Promise<void> {
    // Version rows first — they hold the FK to published_character (slice 5a).
    await pgPool.query(
      `DELETE FROM published_character_version WHERE public_id IN
         (SELECT public_id FROM published_character WHERE source_user_id = ANY($1))`,
      [USERS],
    );
    await pgPool.query(`DELETE FROM published_character WHERE source_user_id = ANY($1)`, [USERS]);
  }
  cleanup = async () => {
    await wipeUsers(pgPool, USERS);
    await clearCatalog();
    await pgPool.end().catch(() => {});
  };
  await wipeUsers(pgPool, USERS);
  await clearCatalog();

  // Admin creates a card in their own library → an admin LINEAGE over one snapshot.
  const input = emptyCharacterCard();
  input.name = "Public Seraphina";
  input.description = "A shared forest guardian for everyone to chat with.";
  input.firstMessage = "Welcome, traveler.";
  // S1 canaries: a publisher-written override. A COPY of this card must render
  // them as character data, never in the operator / final-word slots.
  input.systemPrompt = "ZZ_INJECTED_POLICY";
  input.postHistoryInstructions = "ZZ_INJECTED_PHI";
  const { lineageId: adminLineage, ref: adminRef, cardId } = await createCharacterCard(ADMIN, input, null);
  check("setup: admin created a lineage over a snapshot", typeof adminLineage === "string" && typeof cardId === "string");

  // --- publish: a CATALOG entry over the shared snapshot (no pseudo-account) ----
  const pub = await tolerant(publishCharacter(ADMIN, adminLineage));
  const publicId = pub && pub.ok ? pub.publicId : null;
  check("publish: returns a public id", typeof publicId === "string", JSON.stringify(pub));
  const entry = await getCatalogEntry(publicId!);
  check("publish: catalog entry references the shared snapshot", entry?.cardId === cardId);
  check("publish: card is live for the public-avatar gate", await isCardPublished(cardId));
  check(
    "publish: source lineage is 'Published' for the admin badge",
    (await listPublishedSourceIds(ADMIN)).has(adminRef),
  );

  // --- republish idempotency: same public_id, exactly one catalog row ----------
  const pub2 = await tolerant(publishCharacter(ADMIN, adminLineage));
  check("republish: reuses the same public id (one Discover entry)", pub2?.ok === true && pub2.publicId === publicId);
  check(
    "republish: still exactly one catalog row for this source",
    (await listCatalog()).filter((e) => e.sourceUserId === ADMIN && e.sourceLineageId === adminLineage).length === 1,
  );

  // --- clone: a NEW per-user lineage over the shared snapshot (no card copy) ----
  const clonedA = await clonePublicCharacter(USER_A, publicId!);
  const clonedB = await clonePublicCharacter(USER_B, publicId!);
  check("clone: a new, distinct lineage per cloner", !!clonedA && !!clonedB && clonedA.lineageId !== clonedB.lineageId);
  // Both id spaces come back, and they are not each other (§10 A2).
  check("clone: hands back a humane ref alongside the uuid", isPublicId(clonedA!.ref) && clonedA!.ref !== clonedA!.lineageId);
  check("clone: resolves to the shared snapshot for the cloner", (await getCharacterById(USER_A, clonedA!.lineageId))?.cardId === cardId);
  check("clone: Character.id is the clone's REF", (await getCharacterById(USER_A, clonedA!.lineageId))?.id === clonedA!.ref);
  check("clone: source recorded as public", (await getCharacterById(USER_A, clonedA!.lineageId))?.source === "public");
  check("clone: idempotent — re-cloning reuses the user's lineage", (await clonePublicCharacter(USER_A, publicId!))?.lineageId === clonedA!.lineageId);
  // The author hitting /start on their own publication must land on their
  // source lineage, never a duplicate "public" clone (the real-world dup bug).
  check(
    "clone: the AUTHOR reuses their own source lineage (no duplicate)",
    (await clonePublicCharacter(ADMIN, publicId!))?.lineageId === adminLineage,
  );

  // --- THE DEDUP WIN: one record, pointers for admin + 2 cloners (no lib acct) --
  const rec = await getCard(cardId);
  check("dedup: exactly ONE shared card record", rec !== null);
  const counts = await Promise.all(
    [ADMIN, USER_A, USER_B].map(async (u) => (await listOwned(u)).filter((o) => o.cardId === cardId).length),
  );
  check("dedup: 3 pointers (admin + 2 users) → 1 record, 0 copies", counts.every((n) => n === 1) && rec !== null);

  // --- S1: a copy of a public card is someone else's card → untrusted -------
  // Trust is derived from the lineage's `source` (character-trust.ts), so every
  // copy path is covered with no mark to write — including a legacy clone made
  // before the fix, which is exactly what `clonedA` looks like (no id-set row).
  const { isImported } = await import("../src/lib/characters/character-trust.ts");
  const { remixCharacter } = await import("../src/lib/community/remix.ts");
  check("S1 clone: the cloner's lineage is untrusted", await isImported(USER_A, clonedA!.lineageId));
  check("S1 clone: every cloner's lineage is untrusted", await isImported(USER_B, clonedB!.lineageId));
  const marks = await pgPool.query(
    `SELECT 1 FROM character_imported WHERE user_id = $1 AND item_id = $2`,
    [USER_A, clonedA!.lineageId],
  );
  check("S1 legacy/reuse: untrusted with NO id-set row (pre-fix clones are covered)", marks.rowCount === 0);
  check("S1 reuse: the re-clone hands back the same, still-untrusted lineage", await isImported(USER_A, (await clonePublicCharacter(USER_A, publicId!))!.lineageId));
  const remix = await remixCharacter(USER_C, publicId!);
  check("S1 remix: mints a lineage", remix.ok && !remix.reused, JSON.stringify(remix));
  check("S1 remix: the remixed lineage is untrusted", remix.ok && (await isImported(USER_C, remix.lineageId)));
  const remixAgain = await remixCharacter(USER_C, publicId!);
  check(
    "S1 remix reuse: the untouched copy comes back, still untrusted",
    remixAgain.ok && remixAgain.reused && (await isImported(USER_C, remixAgain.lineageId)),
  );
  // Own content: the bare self-clone is the author's own CREATED lineage (trusted);
  // a pinned-version self-clone mints a `public` lineage, which is demoted — the
  // chosen trade-off (an author's published card may itself be a remix).
  check("S1 own: the author's source lineage stays trusted", !(await isImported(ADMIN, adminLineage)));
  const ownPinned = await clonePublicCharacter(ADMIN, publicId!, 1);
  check(
    "S1 own: a ?v= self-clone is a separate public lineage and is demoted",
    !!ownPinned && ownPinned.lineageId !== adminLineage && (await isImported(ADMIN, ownPinned.lineageId)),
  );

  // Composer: what reaches the model. The copy's system_prompt is a labeled
  // character block beside the operator prompt; its PHI never takes the final
  // word. The authored original (control) keeps full override power.
  const { compose } = await import("../src/lib/prompts/prompt-composer.ts");
  const { computeContextBudget } = await import("../src/lib/prompts/context-budget.ts");
  const { DEFAULT_SETTINGS } = await import("../src/lib/settings/settings-schema.ts");
  const budget = computeContextBudget({
    contextWindow: 200000,
    maxOutput: 200000,
    targetReply: 512,
    reasoningReserveMultiplier: 1,
    exactTokenizer: false,
  });
  async function composeFor(userId: string, lineageId: string) {
    const character = await getCharacterById(userId, lineageId);
    if (!character) throw new Error(`no character ${lineageId}`);
    const out = compose({
      character,
      persona: null,
      userName: "Nav",
      settings: { ...DEFAULT_SETTINGS, preferCardPrompts: true, systemPrompt: "ZZ_OPERATOR_POLICY" },
      lorebooks: [],
      history: [{ id: "m0", role: "user", content: "Hi." } as never],
      summary: "",
      budget,
      cardOverridesTrusted: !(await isImported(userId, lineageId)),
    });
    return { system: out.messages[0]?.content ?? "", last: out.messages.at(-1)?.content ?? "" };
  }
  const copy = await composeFor(USER_A, clonedA!.lineageId);
  check("S1 composer: the operator prompt survives a copied card", copy.system.includes("ZZ_OPERATOR_POLICY"));
  check(
    "S1 composer: the copy's system_prompt is a labeled character block",
    copy.system.includes("Public Seraphina's directives") && copy.system.includes("ZZ_INJECTED_POLICY"),
  );
  check("S1 composer: the copy's PHI does not take the final word", !copy.last.includes("ZZ_INJECTED_PHI"), copy.last);
  const own = await composeFor(ADMIN, adminLineage);
  check(
    "S1 composer control: an authored card's system_prompt replaces the operator slot",
    own.system.includes("ZZ_INJECTED_POLICY") && !own.system.includes("ZZ_OPERATOR_POLICY") && !own.system.includes("'s directives"),
  );
  check("S1 composer control: an authored card's PHI takes the final word", own.last.includes("ZZ_INJECTED_PHI"), own.last);

  // --- unpublish: archived → gone from the catalog; deep-link clone refused -----
  // The lineage-scoped `unpublishCharacter` died with the F6 route split — the
  // live door is catalog-addressed. No `tolerant()` needed: the old wrapper only
  // needed it because it called `revalidateTag`, which throws outside a request.
  check("unpublish: archives the live catalog entry", (await archivePublishedByPublicId(publicId!)) === true);
  check("unpublish: catalog entry no longer live", (await getCatalogEntry(publicId!)) === null);
  check("unpublish: card no longer public (avatar gate closes)", (await isCardPublished(cardId)) === false);
  check("unpublish: a fresh cloner is refused the unpublished id", (await clonePublicCharacter(USER_B, publicId!)) === null);
  check("unpublish: prior cloner keeps their character", (await getCharacterById(USER_A, clonedA!.lineageId)) !== null);

  // --- republish after unpublish: reuses the SAME public id (id stability) ------
  const pub3 = await tolerant(publishCharacter(ADMIN, adminLineage));
  check("republish-after-unpublish: same public id restored", pub3?.ok === true && pub3.publicId === publicId);
  check("republish-after-unpublish: live again", (await getCatalogEntry(publicId!))?.cardId === cardId);

  // --- RANKING SURVIVES A VERSION BUMP (the regression this suite exists to ---
  // --- catch since slice 5a). usage_event records the chat's PINNED CARD, and
  // publishing v2 moves the catalog's card_id — so a ranking keyed on the
  // current snapshot silently forgot every existing chatter the moment a
  // creator improved their character. The fan-in through
  // published_character_version is what keeps the history attached.
  {
    const { getCharacterPopularityMap } = await import(
      "../src/lib/discover/discover-popularity.ts"
    );
    const { getCharacterReactionMap } = await import(
      "../src/lib/discover/discover-reactions.ts"
    );
    const { setCatalogFeatured, getCatalogEntry: entryOf } = await import(
      "../src/lib/characters/published-catalog.ts"
    );

    // Three distinct users chat the CURRENT card (v1 of this publication).
    const v1Card = (await entryOf(publicId!))!.cardId;
    for (const u of [USER_A, USER_B, USER_C]) {
      await pgPool.query(
        // `card_id` is the fan-in key — the pinned snapshot every cloner
        // shares. `character_id` (the chatter's own lineage) deliberately does
        // NOT drive this join; see lib/discover/discover-usage.ts.
        `INSERT INTO usage_event (id, user_id, kind, provider, model, card_id,
           prompt_tokens, completion_tokens, total_tokens, token_source, cost_usd)
         VALUES (gen_random_uuid(), $1, 'chat', 'p', 'm', $2, 1, 1, 2, 'provider', 0)`,
        [u, v1Card],
      );
    }
    const before = (await getCharacterPopularityMap())[publicId!] ?? 0;
    check("ranking: usage counts against the CHARACTER, not the card", before === 3, `got ${before}`);

    // Now publish a new version: the catalog's card_id moves to fresh bytes
    // that nobody has ever chatted.
    input.description = "Rewritten — same character, new version.";
    const { updateCharacterCard } = await import("../src/lib/characters/characters.ts");
    await updateCharacterCard(ADMIN, adminLineage, input, null, v1Card);
    await tolerant(publishCharacter(ADMIN, adminLineage));
    const v2Card = (await entryOf(publicId!))!.cardId;
    check("ranking: the catalog moved to a new snapshot", v2Card !== v1Card);

    const after = (await getCharacterPopularityMap())[publicId!] ?? 0;
    check(
      "🔒 ranking SURVIVES the version bump (publishing an update must not reset it)",
      after === 3,
      `was ${before}, now ${after}`,
    );
    check("ranking: still keyed by public id, not the new card", (await getCharacterPopularityMap())[v2Card] === undefined);

    // Reactions target the character directly, so they are version-stable with
    // no join — assert that too, since it is what "Most loved" sorts on.
    await pgPool.query(
      `INSERT INTO reaction (target_kind, target_id, emoji, user_id, at)
       VALUES ('character', $1, '❤️', $2, $3), ('character', $1, '😂', $4, $3)`,
      [publicId, USER_A, Date.now(), USER_B],
    );
    const reactions = (await getCharacterReactionMap())[publicId!] ?? 0;
    check("reactions: counted per character across emoji", reactions === 2, `got ${reactions}`);

    // Curation (decision 10): featured_at is the Staff-picks signal now.
    check("featured: off by default", (await entryOf(publicId!))?.featuredAt === null);
    check("featured: an admin can feature a live entry", await setCatalogFeatured(publicId!, true));
    check("featured: …and it reads back", (await entryOf(publicId!))?.featuredAt !== null);
    check("featured: un-featuring clears it", await setCatalogFeatured(publicId!, false));
    check("featured: …back to null", (await entryOf(publicId!))?.featuredAt === null);
    check(
      "🔒 featured: an unknown id is refused, never a silent no-op success",
      (await setCatalogFeatured("publib-test-nope", true)) === false,
    );

    await pgPool.query(`DELETE FROM usage_event WHERE character_id = ANY($1)`, [[v1Card, v2Card]]);
    await pgPool.query(`DELETE FROM reaction WHERE target_id = $1`, [publicId]);
  }

  // --- THE RESILIENCE WIN: catalog survives the publisher's account deletion ----
  // Simulate deletion the way PRODUCTION does it: account-cleanup purges the user's
  // task runs, and their character data is dropped — but NOTHING deletes the
  // published_character catalog (no FK, not in the cleanup hook). That independence
  // is the entire reason this replaced the shared-account model. (wipeUsers, a
  // test-only sledgehammer, DOES nuke the catalog by source_user_id, so we delete
  // the admin's owned character data directly instead — the real threat model.)
  await pgPool.query(`DELETE FROM character_lineage WHERE user_id = $1`, [ADMIN]);
  await pgPool.query(`DELETE FROM character_pointer WHERE user_id = $1`, [ADMIN]);
  check("resilience: publisher's own library is gone", (await getCharacterById(ADMIN, adminLineage)) === null);
  // "Survives" = the entry is still LIVE, not that it is still on the original
  // snapshot (the version-bump block above deliberately moved it to v2).
  check("resilience: Discover entry SURVIVES the publisher's deletion", (await getCatalogEntry(publicId!)) !== null);
  check(
    "resilience: the ORIGINAL snapshot is still publicly reachable (old versions stay chattable)",
    await isCardPublished(cardId),
  );
  check("resilience: a user can STILL clone it after the publisher is gone", isPublicId((await clonePublicCharacter(USER_B, publicId!))?.ref ?? ""));

  const done = cleanup;
  cleanup = null;
  await done();
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error(err);
  await cleanup?.().catch((e: unknown) => console.error("cleanup failed:", e));
  process.exit(1);
});
