// Pure-unit tests for Phase 4d — native card import + SSRF guard (docs §4a/§5c).
// No ST, no network. Covers the SSRF guard (pure) and the native JSON import
// path (sanitize → store record + pointer → resolves via getCharacter). The PNG
// path shares the same store logic (only avatarHash differs).
//
//   npm run test:import-native

process.env.CHAR_NATIVE_CHARACTERS = "1";

import { rmSync } from "fs";
import { importCardFile, importCardFromUrl } from "../src/lib/import.ts";
import { getCharacter, listCharacters } from "../src/lib/characters.ts";
import { isImported } from "../src/lib/character-trust.ts";
import { checkPublicUrl } from "../src/lib/ssrf.ts";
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

const USER = "import-native-test";
function cleanup() {
  try {
    rmSync(userDataDir(USER), { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

async function main() {
  cleanup();

  // --- SSRF guard (pure) ----------------------------------------------------
  check("ssrf: allows public https", "url" in checkPublicUrl("https://chub.ai/cards/x.png"));
  check("ssrf: blocks localhost", "error" in checkPublicUrl("http://localhost/x.png"));
  check("ssrf: blocks 127.0.0.1", "error" in checkPublicUrl("http://127.0.0.1/x"));
  check("ssrf: blocks 169.254 metadata", "error" in checkPublicUrl("http://169.254.169.254/latest/meta-data"));
  check("ssrf: blocks 10.x private", "error" in checkPublicUrl("http://10.1.2.3/x"));
  check("ssrf: blocks 192.168 private", "error" in checkPublicUrl("https://192.168.0.1/x"));
  check("ssrf: blocks IPv6 loopback", "error" in checkPublicUrl("http://[::1]/x"));
  check("ssrf: blocks non-http scheme", "error" in checkPublicUrl("file:///etc/passwd"));
  check("ssrf: blocks .internal hostname", "error" in checkPublicUrl("https://db.internal/x"));

  // --- native JSON import ---------------------------------------------------
  const card = {
    spec: "chara_card_v2",
    spec_version: "2.0",
    data: {
      name: "ImportedAria",
      description: "A librarian who imported herself into the store.",
      first_mes: "*She looks up from a dusty tome.*",
      tags: ["Fantasy"],
    },
  };
  const bytes = new Uint8Array(Buffer.from(JSON.stringify(card), "utf8"));
  const result = await importCardFile(USER, bytes, "aria.json", { fileType: "json" });
  check("import(json): ok", result.ok === true);
  const id = result.ok ? result.characterId : "";
  check("import(json): returned a cardId", id.length > 0);

  const ch = await getCharacter(USER, id);
  check("import(json): resolves via getCharacter", ch?.name === "ImportedAria");
  check("import(json): appears in the library", (await listCharacters(USER)).some((c) => c.id === id));
  check("import(json): marked untrusted (imported)", await isImported(USER, id));

  // --- admin-only format refused in native mode -----------------------------
  const yamlBytes = new Uint8Array(Buffer.from("name: x", "utf8"));
  const yamlRes = await importCardFile(USER, yamlBytes, "c.yaml", {
    fileType: "yaml",
    allowUnsafeFormats: true,
  });
  check("import(yaml): refused in native mode (415)", yamlRes.ok === false && yamlRes.status === 415);

  // --- import-by-URL SSRF rejection (no network) ----------------------------
  const badUrl = await importCardFromUrl(USER, "http://127.0.0.1/evil.png");
  check("import-url: SSRF-blocked private URL", badUrl.ok === false && badUrl.status === 400);

  cleanup();
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  cleanup();
  process.exit(1);
});
