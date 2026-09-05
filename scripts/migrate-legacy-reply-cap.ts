// One-off data migration: the legacy reply cap of 300 tokens → the nearest real
// picker step (384).
//
//   npm run migrate:legacy-reply-cap            # dry run: list what would change
//   npm run migrate:legacy-reply-cap -- --write # apply
//
// Why: 300 was SillyTavern's (and our) shipped default for months. The
// six-step picker (REPLY_LENGTH_CHOICES) has no 300 step, so a stored 300 is
// SHOWN as the "200 words · 384-token" pill while the resolver still sends 300 —
// the UI and the cap disagree by 84 tokens. On a reasoning model that gap was
// part of the half-finished-reply bug (2026-09-05). Rounding UP to 384 matches
// what the picker already claims the setting is.
//
// Goes through `readSettings`/`writeSettings` (validated, clamped) for the
// account default, and the drizzle client for the per-chat override — never a
// raw JSONB edit. Idempotent: a second run finds nothing.

import { ensureDatabaseUrl } from "./test-support.ts";
ensureDatabaseUrl();

const WRITE = process.argv.includes("--write");
const LEGACY = 300;
const TARGET = 384;

async function main(): Promise<void> {
  const { pgPool } = await import("@/lib/auth/db");
  const { db } = await import("@/db");
  const { readSettings, writeSettings } = await import("@/lib/settings/settings");
  const { chat } = await import("@/db/schema/chat");
  const { eq } = await import("drizzle-orm");
  const { REPLY_LENGTH_CHOICES } = await import("@/lib/prompts/composer");
  if (!REPLY_LENGTH_CHOICES.some((c) => c.tokens === TARGET)) throw new Error(`${TARGET} is not a picker step`);

  // Account defaults: the JSONB doc's connection.maxTokens.
  const users = (
    await pgPool.query<{ user_id: string }>(
      `select id as user_id from user_settings where (data->'connection'->>'maxTokens')::int = $1`,
      [LEGACY],
    )
  ).rows.map((r) => r.user_id);
  // Per-chat overrides.
  const chats = (
    await pgPool.query<{ id: string; short_id: string }>(
      `select id, short_id from chat where reply_tokens_override = $1`,
      [LEGACY],
    )
  ).rows;

  console.log(`${WRITE ? "APPLY" : "DRY RUN"}: ${users.length} account default(s) and ${chats.length} chat override(s) at ${LEGACY} → ${TARGET}`);
  if (!WRITE) {
    for (const u of users) console.log(`  user ${u}`);
    for (const c of chats) console.log(`  chat ${c.short_id}`);
    await pgPool.end();
    return;
  }

  let changed = 0;
  for (const userId of users) {
    const current = await readSettings(userId);
    if (current.connection.maxTokens !== LEGACY) continue; // raced / already moved
    await writeSettings(userId, { connection: { ...current.connection, maxTokens: TARGET } });
    changed += 1;
  }
  const res = await db.update(chat).set({ replyTokensOverride: TARGET }).where(eq(chat.replyTokensOverride, LEGACY));
  console.log(`  users updated: ${changed}; chats updated: ${res.rowCount ?? 0}`);
  await pgPool.end();
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
