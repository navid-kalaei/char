// Unit test for the §11.18b serving-host resolver in check-catalog.mjs.
//
// That function decides WHICH hosts a declared `contextWindow` has to clear.
// Get it wrong and the deploy gate still prints ✓ while a short-window host
// stays reachable — the exact failure this guard was written to stop (a 1M
// declaration on deepseek-v4-pro passed the OLD gate while Together served it
// at 512000). Pure + offline, so it runs anywhere.
import assert from "node:assert/strict";
import { servingHosts, nameMatchesUpstream, displayedName } from "./check-catalog.mjs";

const EPS = [
  { slug: "deepinfra", name: "DeepInfra", contextLength: 1048576 },
  { slug: "together", name: "Together", contextLength: 512000 },
  { slug: "streamlake", name: "StreamLake", contextLength: 1024000 },
  { slug: "novita", name: "Novita", contextLength: 1048576 },
];
const worst = (hosts) => Math.min(...hosts.map((h) => h.contextLength));

let pass = 0;
const check = (name, fn) => {
  fn();
  pass += 1;
  console.log(`  \x1b[32m✓\x1b[0m ${name}`);
};

check("no prefs → every host counts (allow_fallbacks defaults ON)", () => {
  const { hosts, pinned } = servingHosts(EPS, undefined);
  assert.equal(hosts.length, 4);
  assert.equal(pinned, false);
  assert.equal(worst(hosts), 512000);
});

check("ignore drops exactly the named hosts, fallbacks still on", () => {
  const { hosts } = servingHosts(EPS, { ignore: ["together", "streamlake"] });
  assert.deepEqual(hosts.map((h) => h.slug), ["deepinfra", "novita"]);
  assert.equal(worst(hosts), 1048576);
});

check("order alone does NOT narrow — with fallbacks on it is a preference", () => {
  // The trap: `order` reads like an allowlist. OpenRouter still lets any other
  // host serve unless fallbacks are off, so treating it as one would certify a
  // window the real serving set cannot honour.
  const { hosts } = servingHosts(EPS, { order: ["deepinfra"] });
  assert.equal(hosts.length, 4);
  assert.equal(worst(hosts), 512000);
});

check("order + allowFallbacks:false narrows to the pinned hosts", () => {
  const { hosts, pinned } = servingHosts(EPS, { order: ["deepinfra"], allowFallbacks: false });
  assert.deepEqual(hosts.map((h) => h.slug), ["deepinfra"]);
  assert.equal(pinned, true);
});

check("ignore applies even when fallbacks are off", () => {
  const { hosts } = servingHosts(EPS, {
    order: ["deepinfra", "together"],
    ignore: ["together"],
    allowFallbacks: false,
  });
  assert.deepEqual(hosts.map((h) => h.slug), ["deepinfra"]);
});

// --- display name vs the real model name (the legal-facing claim) ---

check("exact upstream name matches", () => {
  assert.ok(nameMatchesUpstream("DeepSeek: DeepSeek V4 Pro 0423", "DeepSeek: DeepSeek V4 Pro 0423"));
});

check("upstream build tag may be dropped", () => {
  assert.ok(nameMatchesUpstream("DeepSeek: DeepSeek V4 Pro", "DeepSeek: DeepSeek V4 Pro 0423"));
});

check("a DIFFERENT model family is still caught", () => {
  // The claim this guard exists for: a repin leaves the old name making a false
  // statement about what the user is actually talking to.
  assert.ok(!nameMatchesUpstream("DeepSeek: DeepSeek V4 Pro", "DeepSeek: DeepSeek V4 Flash 0423"));
  assert.ok(!nameMatchesUpstream("Char Prime", "AionLabs: Aion-2.0"));
});

check("only a TRAILING 4-digit tag is dropped, not a parameter count", () => {
  // "405B"/"70B" are part of the name; stripping them would let a 70B model
  // display as its 405B sibling.
  assert.ok(!nameMatchesUpstream("Nous: Hermes 4", "Nous: Hermes 4 405B"));
  assert.ok(!nameMatchesUpstream("Qwen: Qwen2.5 VL", "Qwen: Qwen2.5 VL 72B Instruct"));
});

check("a mid-name number is not a build tag", () => {
  assert.ok(!nameMatchesUpstream("AionLabs: Aion", "AionLabs: Aion-2.0"));
});

// --- the version chip is PART of the claim (CharModel.version) ---

check("the version chip is folded into the displayed name", () => {
  assert.equal(
    displayedName({ name: "DeepSeek: DeepSeek V4 Flash", version: "0731" }),
    "DeepSeek: DeepSeek V4 Flash 0731"
  );
});

check("no version, blank version, and a non-string are the name alone", () => {
  assert.equal(displayedName({ name: "MiniMax: MiniMax M3" }), "MiniMax: MiniMax M3");
  assert.equal(displayedName({ name: "MiniMax: MiniMax M3", version: "   " }), "MiniMax: MiniMax M3");
  assert.equal(displayedName({ name: "MiniMax: MiniMax M3", version: 731 }), "MiniMax: MiniMax M3");
  assert.equal(displayedName({}), "");
});

check("name + chip must match the upstream build EXACTLY", () => {
  // The two V4 Flash builds share a `name` by design and are told apart only by
  // the chip, so the chip is the whole claim. Dropping the tag is no longer a
  // way out once a version is set.
  const flash0731 = { name: "DeepSeek: DeepSeek V4 Flash", version: "0731" };
  assert.ok(nameMatchesUpstream(displayedName(flash0731), "DeepSeek: DeepSeek V4 Flash 0731"));
  // A STALE chip on a repinned backend is the bug this catches — `name` alone
  // would have passed here via the trailing-build-tag tolerance.
  assert.ok(!nameMatchesUpstream(displayedName(flash0731), "DeepSeek: DeepSeek V4 Flash 0423"));
  assert.ok(nameMatchesUpstream(flash0731.name, "DeepSeek: DeepSeek V4 Flash 0423"));
});

console.log(`\n\x1b[32m=== ${pass} passed, 0 failed ===\x1b[0m`);
