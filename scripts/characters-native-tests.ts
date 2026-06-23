// Pure-unit tests for Phase 4b — native character CRUD on the content-addressed
// store (docs §5c). Exercises characters.ts with CHAR_NATIVE_CHARACTERS=1: no
// ST, no DB, no network. Validates the create → list → get → tag → delete
// round-trip AND the card-JSON → Character mapping (the rich shape the chat
// route + UI consume: summary, alternateGreetings, world, characterNote, PHI…).
//
//   npm run test:characters-native

process.env.CHAR_NATIVE_CHARACTERS = "1";

import { rmSync } from "fs";
import {
  createCharacterCard,
  listCharacters,
  getCharacter,
  deleteCharacterCard,
  writeCharacterTags,
  characterIsNsfw,
} from "../src/lib/characters.ts";
import { emptyCharacterCard } from "../src/lib/character-card.ts";
import { userDataDir } from "../src/lib/user-paths.ts";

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

const USER = "chars-native-test-a";
const USER_B = "chars-native-test-b";

function cleanup() {
  for (const u of [USER, USER_B]) {
    try {
      rmSync(userDataDir(u), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

async function main() {
  cleanup();

  const input = emptyCharacterCard();
  input.name = "Seraphina";
  input.description = "A guardian of the ancient forest, calm and watchful.";
  input.firstMessage = "*She steps out from the trees.* You found me.";
  input.personality = "calm, watchful, kind";
  input.scenario = "Deep in the whispering woods.";
  input.alternateGreetings = ["*A twig snaps behind you.*", "*She was already waiting.*"];
  input.systemPrompt = "Stay in character as Seraphina.";
  input.postHistoryInstructions = "Never break character.";
  input.world = "Whispering Woods";
  input.tags = ["Fantasy", "OC"];
  input.depthPrompt = { prompt: "Seraphina is bound to the forest.", depth: 4, role: "system" };

  const avatar = new File([Buffer.from("PNG-bytes-for-seraphina")], "sera.png", { type: "image/png" });
  const { characterId } = await createCharacterCard(USER, input, avatar);
  check("create: returns a cardId", typeof characterId === "string" && characterId.length > 0);

  // --- list -----------------------------------------------------------------
  const list = await listCharacters(USER);
  check("list: includes the created character", list.some((c) => c.id === characterId));
  check("list: name mapped", list.find((c) => c.id === characterId)?.name === "Seraphina");

  // --- get + full field mapping ---------------------------------------------
  const ch = await getCharacter(USER, characterId);
  check("get: resolves", ch !== null);
  if (ch) {
    check("map: firstMessage", ch.firstMessage === input.firstMessage);
    check("map: alternateGreetings", ch.alternateGreetings.length === 2);
    check("map: systemPrompt (card override)", ch.systemPrompt === "Stay in character as Seraphina.");
    check("map: postHistoryInstructions (PHI)", ch.postHistoryInstructions === "Never break character.");
    check("map: world link", ch.world === "Whispering Woods");
    check("map: characterNote depth_prompt", ch.characterNote?.prompt === "Seraphina is bound to the forest.");
    check("map: tags", ch.tags.includes("Fantasy") && ch.tags.includes("OC"));
    check("map: summary parsed (blurb or traits)", ch.summary.blurb.length > 0 || ch.summary.traits.length > 0);
    check("map: avatarPath points at the avatar route", ch.avatarPath === `/api/avatar/${characterId}`);
    check("map: not archived", ch.archived === false);
  }

  // --- tag override (immutable record, stable id) ---------------------------
  await writeCharacterTags(USER, characterId, "Seraphina", ["Fantasy", "OC", "nsfw"]);
  const tagged = await getCharacter(USER, characterId);
  check("tags: override applied, id unchanged", tagged?.id === characterId && tagged?.tags.includes("nsfw"));
  check("tags: characterIsNsfw true", tagged ? characterIsNsfw(tagged) : false);

  // --- isolation ------------------------------------------------------------
  check("isolation: other user's list empty", (await listCharacters(USER_B)).length === 0);
  check("isolation: other user can't get it", (await getCharacter(USER_B, characterId)) === null);

  // --- delete ---------------------------------------------------------------
  await deleteCharacterCard(USER, characterId, { deleteChats: false });
  check("delete: gone from list", !(await listCharacters(USER)).some((c) => c.id === characterId));
  check("delete: get returns null", (await getCharacter(USER, characterId)) === null);

  cleanup();
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  cleanup();
  process.exit(1);
});
