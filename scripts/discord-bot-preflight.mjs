// Live Discord BOT preflight — proves the membership-detection token can read
// the guild before a deploy ships. check-env.mjs proves the STRING is shaped
// like a bot token; this proves the token is live AND the bot is actually in
// the server (a reset token is a 401 here, a bot never invited is a 403/404 —
// either would make every membership read fail and every member get the Join
// ask again, silently).
//
// READ-ONLY: one GET /guilds/{id}. It posts nothing and needs no permission
// beyond the bot being a member.
//
// Failure semantics (the project rule: block on PROVEN misconfig, warn on
// cannot-verify):
//   401/403/404         → token rotated / bot not in guild / wrong guild id → exit 1, BLOCKS
//   429 / 5xx / network → Discord having a bad minute → warn, exit 0
//   token blank         → feature off, nothing to verify → skip, exit 0
//
// Usage: node scripts/discord-bot-preflight.mjs [envfile]   (default
// .env.production; a *.enc path is decrypted via sops). Run by deploy.sh step 2.

import { readEnvFile } from "./lib/env-file.mjs";

const path = process.argv[2] ?? ".env.production";

let env;
try {
  env = readEnvFile(path);
} catch (e) {
  console.error(`✗ cannot read/decrypt ${path}: ${e.message}`);
  process.exit(1);
}

const token = (env.DISCORD_BOT_TOKEN ?? "").trim();
const guildId = (env.DISCORD_GUILD_ID ?? "").trim();

console.log(`\nDiscord bot (membership detection) preflight — ${path}`);

if (!token) {
  console.log("  ⊘ DISCORD_BOT_TOKEN not set — membership detection off, nothing to verify");
  process.exit(0);
}
// Pairing is check-env's ERROR; repeated here so a direct run is self-contained.
if (!guildId) {
  console.log("  ✗ DISCORD_BOT_TOKEN set but DISCORD_GUILD_ID blank — no guild to read");
  process.exit(1);
}

let res;
try {
  res = await fetch(`https://discord.com/api/v10/guilds/${encodeURIComponent(guildId)}`, {
    headers: { Authorization: `Bot ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
} catch (e) {
  console.log(`  ⚠ Discord unreachable (${e.message}) — cannot verify (not blocking)`);
  process.exit(0);
}

if (res.status === 401) {
  console.log("  ✗ Discord rejected the bot token (401) — it was RESET or mis-pasted. Every membership read would fail and members would be asked to join.");
  console.log("\n✗ Discord bot preflight FAILED — Developer Portal → Bot → Reset Token, then npm run env:edit");
  process.exit(1);
}
if (res.status === 403 || res.status === 404) {
  console.log(`  ✗ The bot cannot read guild ${guildId} (${res.status}) — it is not in that server, or DISCORD_GUILD_ID is wrong.`);
  console.log("\n✗ Discord bot preflight FAILED — invite the bot (OAuth2 URL Generator, scope `bot`, no permissions) or fix DISCORD_GUILD_ID");
  process.exit(1);
}
if (!res.ok) {
  console.log(`  ⚠ Discord answered ${res.status} — cannot verify (not blocking)`);
  process.exit(0);
}
let name = "?";
try {
  const body = await res.json();
  if (body && typeof body === "object" && typeof body.name === "string") name = body.name;
} catch {
  /* a 200 with an odd body is still a live token in the right guild */
}
console.log(`  ✓ bot reads guild "${name}" (${guildId}) — membership detection is live`);
console.log("\n✓ Discord bot preflight passed");
process.exit(0);
