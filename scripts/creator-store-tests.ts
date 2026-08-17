// Integration tests for the Character Creator v2 data layer (slice 1). Needs
// DATABASE_URL. Covers the contracts the later slices consume verbatim:
//   - an idea is verbatim + permanent, and an exact match REOPENS it
//   - "" is a valid idea (pure inspiration mode), one per user
//   - per-user isolation: the same sentence from two accounts is two ideas, and
//     no read or write crosses the boundary
//   - shelf rollups: counts by suggestion/build state + the first 3 cast avatars
//   - skip/dedupe bookkeeping: skipped and dropped_dup rows are KEPT as data and
//     filtered on read, never deleted
//   - the sticky 4|6|8 cap round-trips through user settings
//   - account erasure purges every creator row
//
//   npm run test:creator-store

import { ensureDatabaseUrl, wipeUsers } from "./test-support.ts";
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

const USER_A = "creator-test-a";
const USER_B = "creator-test-b";
const IDEA = "a melancholy lighthouse keeper who talks to storms";

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("  \x1b[33m⊘ SKIP\x1b[0m DATABASE_URL not set / .env.local not found");
    return;
  }
  const store = await import("../src/lib/characters/creator-store.ts");
  const cstore = await import("../src/lib/characters/character-store.ts");
  const schema = await import("../src/lib/characters/creator-schema.ts");
  const settings = await import("../src/lib/settings/settings.ts");
  const erasure = await import("../src/lib/auth/account-erasure.ts");
  const { pgPool } = await import("../src/lib/auth/db.ts");
  await wipeUsers(pgPool, [USER_A, USER_B]);

  // --- ideas: create, reopen, verbatim ---------------------------------------
  const first = await store.createOrReopenIdea(USER_A, IDEA);
  check("idea: created", first.reopened === false && first.idea.text === IDEA);
  check("idea: has a humane short ref", /^[a-z0-9]{12}$/.test(first.idea.shortId));

  const again = await store.createOrReopenIdea(USER_A, IDEA);
  check("reopen: exact match returns the SAME idea (no twin)", again.idea.id === first.idea.id);
  check("reopen: reported as a reopen", again.reopened === true);
  check(
    "reopen: bumps lastOpenedAt, never createdAt",
    again.idea.createdAt === first.idea.createdAt &&
      again.idea.lastOpenedAt >= first.idea.lastOpenedAt
  );

  const other = await store.createOrReopenIdea(USER_A, "retired villain running a flower shop");
  check("idea: a different sentence is a different idea", other.idea.id !== first.idea.id);

  // The route trims before it stores; the trimmed form is BOTH what's kept and
  // what's matched, so a stray trailing space must not fork a twin.
  const trimmed = schema.createIdeaBodySchema.parse({ text: `  ${IDEA}  ` });
  const viaTrim = await store.createOrReopenIdea(USER_A, trimmed.text);
  check("reopen: surrounding whitespace still matches", viaTrim.idea.id === first.idea.id);
  check("verbatim: stored text is untouched otherwise", viaTrim.idea.text === IDEA);

  // Empty sentence = "pure inspiration mode" — valid, and exactly one per user.
  const blank1 = await store.createOrReopenIdea(USER_A, "");
  const blank2 = await store.createOrReopenIdea(USER_A, "");
  check("idea: empty sentence is valid", blank1.idea.text === "");
  check("idea: one empty idea per user (reopens)", blank1.idea.id === blank2.idea.id);

  // --- isolation -------------------------------------------------------------
  const bIdea = await store.createOrReopenIdea(USER_B, IDEA);
  check("isolation: same sentence, other user → separate idea", bIdea.idea.id !== first.idea.id);
  check("isolation: A cannot read B's idea by id", (await store.getIdea(USER_A, bIdea.idea.id)) === null);
  check(
    "isolation: A cannot resolve B's short ref",
    (await store.resolveIdeaRef(USER_A, bIdea.idea.shortId)) === null
  );
  check(
    "isolation: owner resolves their own ref",
    (await store.resolveIdeaRef(USER_A, first.idea.shortId))?.id === first.idea.id
  );

  // --- suggestions: lifecycle bookkeeping ------------------------------------
  const deal = async (name: string, status: "dealt" | "dropped_dup" = "dealt") =>
    store.recordSuggestion(USER_A, first.idea.id, {
      name,
      hook: `she thinks you're the storm — ${name}`,
      blurb: "Last keeper of a decommissioned light.",
      tags: ["melancholy", "coastal-gothic"],
      status,
    });

  const maren = await deal("Maren Voss");
  const edda = await deal("Old Edda");
  const ilya = await deal("Ilya Petrov");
  const twin = await deal("Maren Voss (twin)", "dropped_dup");
  check("suggestion: dealt cards persisted", !!maren && !!edda && !!ilya && !!twin);

  check(
    "isolation: cannot write a suggestion onto another user's idea",
    (await store.recordSuggestion(USER_B, first.idea.id, {
      name: "Trespasser",
      hook: "h",
      blurb: "b",
      tags: [],
      status: "dealt",
    })) === null
  );

  const dealtList = await store.listSuggestions(USER_A, first.idea.id);
  check("dedupe: dropped_dup never reaches the screen", !dealtList.some((s) => s.id === twin));
  check("suggestion: dealt cards do", dealtList.length === 3);
  check(
    "suggestion: tags round-trip",
    dealtList.every((s) => s.tags.join() === "melancholy,coastal-gothic")
  );
  check(
    "suggestion: unbuilt card has no character ref",
    dealtList.every((s) => s.characterRef === null)
  );

  if (!edda) throw new Error("fixture: suggestion insert returned null");
  check("skip: recorded", await store.setSuggestionStatus(USER_A, edda, "skipped"));
  const afterSkip = await store.listSuggestions(USER_A, first.idea.id);
  check("skip: not reshown", !afterSkip.some((s) => s.id === edda));
  const asData = await store.listSuggestions(USER_A, first.idea.id, { statuses: ["skipped"] });
  check("skip: KEPT as pick-rate data (not deleted)", asData.length === 1 && asData[0]?.id === edda);
  check(
    "skip: still dedupe material, so no twin is dealt beside it",
    (await store.ideaDedupeContext(USER_A, first.idea.id)).some((d) => d.name === "Old Edda")
  );

  // "aren't shown again THIS SESSION" (§02) is a window, not a tombstone. There
  // is no clock seam in this layer, so the row IS the clock: age the skip past
  // SKIP_SESSION_MS and the card must return to the deck.
  await pgPool.query("UPDATE creator_suggestion SET skipped_at = $1 WHERE id = $2", [
    Date.now() - 31 * 60_000,
    edda,
  ]);
  const afterWindow = await store.listSuggestions(USER_A, first.idea.id);
  check("skip: an aged-out skip re-enters the deck", afterWindow.some((s) => s.id === edda));
  check(
    "skip: it returns still labelled `skipped` — the pick-rate signal is permanent",
    afterWindow.find((s) => s.id === edda)?.status === "skipped"
  );
  await store.setSuggestionStatus(USER_A, edda, "skipped");
  check(
    "skip: re-skipping restarts the window",
    !(await store.listSuggestions(USER_A, first.idea.id)).some((s) => s.id === edda)
  );
  check(
    "isolation: B cannot relabel A's suggestion",
    (await store.setSuggestionStatus(USER_B, edda, "picked")) === false
  );

  // --- builds: the cast is a group-by ----------------------------------------
  const avatar = await cstore.putAvatar(Buffer.from("PNG-creator-test-avatar"));
  const mkCharacter = async (name: string, withAvatar: boolean) => {
    const cardId = await cstore.putCard({ name }, withAvatar ? avatar : null, Date.now());
    return cstore.createLineage(USER_A, cardId, "created", Date.now());
  };

  const linMaren = await mkCharacter("Maren Voss", true);
  const linIlya = await mkCharacter("Ilya Petrov", true);
  const linAsWritten = await mkCharacter("The Lantern-Warden", false);

  if (!maren || !ilya) throw new Error("fixture: suggestion insert returned null");
  check("build: started", await store.startBuild(USER_A, {
    lineageId: linMaren,
    ideaId: first.idea.id,
    suggestionId: maren,
  }));
  await store.startBuild(USER_A, { lineageId: linIlya, ideaId: first.idea.id, suggestionId: ilya });
  // The "build my idea as written" escape hatch — an idea, no suggestion.
  await store.startBuild(USER_A, { lineageId: linAsWritten, ideaId: first.idea.id });

  check(
    "isolation: cannot build onto another user's idea",
    (await store.startBuild(USER_B, { lineageId: linMaren, ideaId: first.idea.id })) === false
  );
  check(
    "isolation: cannot stamp provenance onto another user's character",
    (await store.startBuild(USER_B, { lineageId: linMaren, ideaId: bIdea.idea.id })) === false
  );

  const picked = await store.listSuggestions(USER_A, first.idea.id, { statuses: ["picked"] });
  check("build: picking the suggestion is part of the same write", picked.length === 2);
  check(
    "build: the built card carries its character ref",
    typeof picked.find((s) => s.id === maren)?.characterRef === "string"
  );

  const build = await store.getBuild(USER_A, linMaren);
  check("build: row exists from build START, as a DRAFT", build?.status === "draft");
  check("build: no sections yet", Object.keys(build?.sections ?? {}).length === 0);
  check("isolation: B cannot read A's build", (await store.getBuild(USER_B, linMaren)) === null);

  const failedAt = Date.now();
  check(
    "build: section state + failure recorded",
    await store.setBuildState(USER_A, linMaren, {
      status: "ready",
      sections: { voice: { state: "done", at: failedAt }, portrait: { state: "failed", error: "render_failed", at: failedAt } },
    })
  );
  const built = await store.getBuild(USER_A, linMaren);
  check("build: status advanced to ready", built?.status === "ready");
  check(
    "build: per-section failure survives the round trip",
    built?.sections.portrait?.state === "failed" && built.sections.portrait.error === "render_failed"
  );
  check(
    "isolation: B cannot advance A's build",
    (await store.setBuildState(USER_B, linMaren, { status: "draft" })) === false
  );

  const cast = await store.listCast(USER_A, first.idea.id);
  check("cast: every character from the idea, drafts included", cast.length === 3);
  check(
    "cast: names come from the card, not a stale copy",
    cast.map((c) => c.name).sort().join("|") === "Ilya Petrov|Maren Voss|The Lantern-Warden"
  );
  check("cast: refs are the humane short id", cast.every((c) => /^[a-z0-9]{12}$/.test(c.characterRef)));
  // Slice 6 (§05b): the cell's italic line and the half of `buildIsWriting`
  // that separates "still being written" from an abandoned DRAFT. The hook is
  // read out of the CARD (data.extensions.identity), never cached creator-side,
  // so a ✎ edit to it can never leave the grid showing the old one.
  check(
    "cast: the hook rides from the card's identity extension",
    cast.every((c) => typeof c.hook === "string"),
    JSON.stringify(cast.map((c) => [c.name, c.hook])),
  );
  check(
    "cast: the charge state rides, so writing vs abandoned is answerable",
    cast.every((c) => c.charge === null || schema.CREATOR_CHARGE_STATES.includes(c.charge)),
  );
  check("cast: portrait-less member reports a null avatar", cast.some((c) => c.avatarHash === null));
  check(
    "cast: the as-written build has no suggestion",
    cast.some((c) => c.suggestionId === null)
  );
  check("isolation: B's cast for A's idea is empty", (await store.listCast(USER_B, first.idea.id)).length === 0);
  const cappedCast = await store.listCast(USER_A, first.idea.id, { limit: 2 });
  check(
    "cast: a limit keeps the NEWEST members, still in build order",
    cappedCast.length === 2 &&
      cappedCast[0]?.name === "Ilya Petrov" &&
      cappedCast[1]?.name === "The Lantern-Warden"
  );

  // --- shelf rollups ---------------------------------------------------------
  const shelf = await store.listIdeas(USER_A);
  check(
    "shelf: every idea, NEWEST-CREATED first",
    // IDEA + "retired villain…" + the empty one; the reopens forked nothing.
    shelf.length === 3 &&
      shelf.every((r, i) => i === 0 || (shelf[i - 1]?.createdAt ?? 0) >= r.createdAt)
  );
  check(
    // §01 says "newest first", full stop. IDEA was reopened three times and is
    // still the OLDEST sentence, so it must stay at the BOTTOM: reopening an
    // idea must never reshuffle the shelf under the user.
    "shelf: reopening does not reorder the shelf",
    shelf[shelf.length - 1]?.ref === first.idea.shortId
  );
  const row = shelf.find((i) => i.ref === first.idea.shortId);
  check("shelf: cast count counts drafts too", row?.castCount === 3);
  check("shelf: build counts split by state", row?.buildCounts.ready === 1 && row.buildCounts.draft === 2);
  check(
    "shelf: suggestion counts split by lifecycle",
    row?.suggestionCounts.picked === 2 &&
      row.suggestionCounts.skipped === 1 &&
      row.suggestionCounts.dropped_dup === 1
  );
  check("shelf: at most 3 avatars", row?.castAvatars.length === 3);
  check(
    "shelf: an unrendered member contributes a null, so strip and count agree",
    row?.castAvatars.filter((a) => a === null).length === 1 &&
      row.castAvatars.filter((a) => a !== null).length === 2
  );
  // The strip renders these directly, so they must be the AVATAR route — not the
  // hash, and not `/img/<hash>` (the generated-image gate, which 404s for any
  // avatar with no live `generated_image` row).
  check(
    "shelf: avatars are /api/avatar/<cardId> paths, never bare hashes",
    row?.castAvatars.every((a) => a === null || (a.startsWith("/api/avatar/") && !a.includes(avatar))) === true,
    JSON.stringify(row?.castAvatars)
  );
  check("shelf: an untouched idea rolls up to zero", shelf.find((i) => i.ref === other.idea.shortId)?.castCount === 0);
  check("isolation: B's shelf holds only B's idea", (await store.listIdeas(USER_B)).length === 1);

  // --- the library's pending overlay (slice 6, §05b) -------------------------
  // "My characters is the ONE place every in-flight build is visible" — the
  // character rows are already in the grid (a build early-creates them), so the
  // library needs exactly this: which lineages are still unfinished.
  const drafts = await store.listDraftBuilds(USER_A);
  check("library: only UNFINISHED builds are listed", drafts.size === 2);
  check("library: the ready build is absent — it is just a character now", !drafts.has(linMaren));
  check(
    "library: each row carries what buildIsWriting needs",
    [...drafts.values()].every(
      (d) => typeof d.sections === "object" && (d.charge === null || typeof d.charge === "string"),
    ),
  );
  check("isolation: B sees none of A's drafts", (await store.listDraftBuilds(USER_B)).size === 0);

  const detail = await store.getIdeaDetail(USER_A, first.idea.id);
  check("detail: one call returns idea + suggestions + cast", detail?.cast.length === 3 && detail.suggestions.length === 2);
  check("detail: the rollup matches the shelf row", detail?.idea.castCount === row?.castCount);
  check("detail: foreign idea → null", (await store.getIdeaDetail(USER_B, first.idea.id)) === null);

  // --- the poll payload is bounded, the counts are not -----------------------
  // GET /api/creator/ideas/[ref] is polled while a deal is in flight, and the
  // design means an idea to grow forever — so the ARRAYS cap while the rollup
  // stays honest. Seeded in bulk: this is a read-path property, not a write one.
  const big = await store.createOrReopenIdea(USER_A, "a whole crowd of lighthouse keepers");
  const overflow = schema.CREATOR_LIST_LIMIT + 5;
  await pgPool.query(
    `INSERT INTO creator_suggestion (id, idea_id, user_id, name, hook, blurb, tags, status, created_at)
     SELECT gen_random_uuid()::text, $1, $2, 'Keeper ' || g, 'h', 'b', '[]'::jsonb, 'dealt', $3::bigint + g
       FROM generate_series(1, $4) g`,
    [big.idea.id, USER_A, Date.now(), overflow]
  );
  const capped = await store.listSuggestions(USER_A, big.idea.id);
  check("cap: the list stops at CREATOR_LIST_LIMIT", capped.length === schema.CREATOR_LIST_LIMIT);
  check(
    "cap: it keeps the NEWEST cards, still in deal order",
    capped[0]?.name === `Keeper ${overflow - schema.CREATOR_LIST_LIMIT + 1}` &&
      capped[capped.length - 1]?.name === `Keeper ${overflow}`
  );
  check(
    "cap: the rollup still reports the TRUE total — the count never lies",
    (await store.listIdeas(USER_A)).find((i) => i.ref === big.idea.shortId)
      ?.suggestionCounts.dealt === overflow
  );

  // --- the sticky cap --------------------------------------------------------
  check("cap: defaults to 6", (await settings.readSettings(USER_A)).creatorMaxSuggestions === 6);
  await settings.writeSettings(USER_A, { creatorMaxSuggestions: 8 });
  check("cap: persists per account", (await settings.readSettings(USER_A)).creatorMaxSuggestions === 8);
  check("cap: is per-user", (await settings.readSettings(USER_B)).creatorMaxSuggestions === 6);
  let capRejected = false;
  try {
    await settings.writeSettings(USER_A, {
      // A value outside 4|6|8 must be a parse error, not a silent clamp — the
      // cap is a spend ceiling, so an unrecognised one must never be honoured.
      creatorMaxSuggestions: 99 as unknown as 8,
    });
  } catch {
    capRejected = true;
  }
  check("cap: an out-of-range value is rejected", capRejected);
  check("cap: the rejected write left the stored value alone", (await settings.readSettings(USER_A)).creatorMaxSuggestions === 8);

  // --- deleting the character removes its cast cell (FK cascade, no ghosts) ---
  await cstore.deleteLineage(USER_A, linIlya);
  const afterDelete = await store.listCast(USER_A, first.idea.id);
  check("cascade: a deleted character leaves no ghost cell", afterDelete.length === 2);
  check(
    "cascade: its suggestion survives as pick-rate data",
    (await store.listSuggestions(USER_A, first.idea.id, { statuses: ["picked"] })).length === 2
  );

  // --- account erasure -------------------------------------------------------
  // The idea sentence and the suggestion prose are user content: the deferred
  // content erasure must take them, not leave them behind like library metadata.
  await erasure.eraseAccountContent(USER_A);
  check("erasure: ideas purged", (await store.listIdeas(USER_A)).length === 0);
  check("erasure: suggestions purged", (await store.listSuggestions(USER_A, first.idea.id, { statuses: ["dealt", "picked", "skipped", "dropped_dup"] })).length === 0);
  check("erasure: builds purged", (await store.getBuild(USER_A, linMaren)) === null);
  check("erasure: the character itself survives (library, not content)", (await cstore.getLineage(USER_A, linMaren)) !== null);
  check("erasure: another account is untouched", (await store.listIdeas(USER_B)).length === 1);

  await wipeUsers(pgPool, [USER_A, USER_B]);
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
