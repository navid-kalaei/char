// Activate the Discord funnel: validate a real invite and write it into
// .env.local so every Discord surface (nav, footer, modal, nudges, showcase,
// settings, email) turns on. All surfaces self-gate on NEXT_PUBLIC_DISCORD_INVITE_URL,
// so this one value is the on/off switch for the whole funnel.
//
// Usage:
//   node scripts/discord-activate.mjs                       # auto: read instant_invite from the server widget
//   node scripts/discord-activate.mjs https://discord.gg/abc123   # set a specific invite
//
// Auto mode needs the Server Widget enabled (Discord → Server Settings →
// Widget → Enable Server Widget). The widget also powers the live "X online" count.
import { readFileSync, writeFileSync } from "node:fs";

const ENV_PATH = new URL("../.env.local", import.meta.url);
const env = readFileSync(ENV_PATH, "utf8");
const guildId = env.match(/^DISCORD_GUILD_ID=(.+)$/m)?.[1]?.trim();

// Pull just the invite code from a full URL or bare code.
const codeOf = (s) => s.trim().replace(/^https?:\/\/(discord\.gg|discord\.com\/invite)\//i, "").replace(/\/.*$/, "");

async function validateInvite(code) {
  const res = await fetch(`https://discord.com/api/v10/invites/${encodeURIComponent(code)}?with_counts=true`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.code === 10006) {
    throw new Error(`Invite "${code}" is invalid (${body?.message ?? res.status}). Make sure it never expires and has unlimited uses.`);
  }
  return body; // { guild: {name,id}, approximate_presence_count, ... }
}

async function inviteFromWidget() {
  if (!guildId) throw new Error("DISCORD_GUILD_ID not set in .env.local — can't read the widget.");
  const res = await fetch(`https://discord.com/api/guilds/${encodeURIComponent(guildId)}/widget.json`);
  const body = await res.json().catch(() => ({}));
  if (body?.code === 50004) {
    throw new Error(
      "Server Widget is disabled. Enable it in Discord → Server Settings → Widget → " +
      "Enable Server Widget, then re-run this. (Or pass an invite URL as an argument.)",
    );
  }
  if (!res.ok) throw new Error(`widget.json failed: ${body?.message ?? res.status}`);
  if (!body?.instant_invite) {
    throw new Error("Widget is on but has no instant invite — set an invite channel in the Widget settings, or pass an invite URL as an argument.");
  }
  console.log(`Widget: "${body.name}" — ${body.presence_count ?? "?"} online now.`);
  return body.instant_invite;
}

const arg = process.argv[2];
let inviteUrl;
try {
  const code = arg ? codeOf(arg) : codeOf(await inviteFromWidget());
  const info = await validateInvite(code);
  inviteUrl = `https://discord.gg/${code}`;
  console.log(`✓ Valid invite to "${info.guild?.name ?? "?"}"` +
    (info.approximate_presence_count != null ? ` (${info.approximate_presence_count} online).` : "."));
} catch (err) {
  console.error(`✗ ${err.message}`);
  process.exit(1);
}

const line = `NEXT_PUBLIC_DISCORD_INVITE_URL=${inviteUrl}`;
const next = /^NEXT_PUBLIC_DISCORD_INVITE_URL=.*$/m.test(env)
  ? env.replace(/^NEXT_PUBLIC_DISCORD_INVITE_URL=.*$/m, line)
  : `${env.trimEnd()}\n${line}\n`;
writeFileSync(ENV_PATH, next);

console.log(`✓ Set ${line}`);
console.log("→ Restart the dev server (NEXT_PUBLIC_ vars are read at startup) and all Discord surfaces go live.");
