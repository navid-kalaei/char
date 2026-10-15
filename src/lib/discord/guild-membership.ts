// Is this user already in the Char Discord? (docs/features/discord-growth.md
// §2.4 "members are never asked"; attention-moments Session 3.) Two reads:
//
//  1. `discordAccountId(userId)` — the Discord user id Better Auth stored when
//     they signed in with Discord. The `account` table is Better-Auth-owned and
//     NOT in the Drizzle schema (src/db/schema/auth.ts), so it is read through
//     the `db` client with a `sql` fragment, scoped by `userId` (hygiene rule
//     6; verified by execution per rule 15 — the column names are camelCase,
//     quoted). Email-only users have no row → null → nothing is ever fetched.
//  2. `isGuildMember(discordUserId)` — GET /guilds/{guild}/members/{id} with
//     the bot token. 200 → true, 404 → false, anything else (blank token, no
//     guild id, 401/403 = misconfig, 429/5xx, network, timeout) → null =
//     UNKNOWN. Unknown is never "not a member": the caller keeps asking, so a
//     Discord outage costs nothing but the ask we would have made anyway. Fixed
//     host, so no SSRF surface, but the ids are path segments and are encoded.
//
// Read-only. The deploy preflight (scripts/discord-bot-preflight.mjs) proves
// the token can read the guild before this code ever runs in production.

import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";

/** Server-only (no NEXT_PUBLIC_ prefix): the bot token is never bundled. */
export function membershipLookupEnabled(): boolean {
  return Boolean(process.env.DISCORD_BOT_TOKEN?.trim() && process.env.DISCORD_GUILD_ID?.trim());
}

/** Bound the per-navigation poll: a hung Discord API never stalls `/api/moments`. */
const MEMBER_TIMEOUT_MS = 3000;

/** Minimal parse of the 200 body: the member object's `user.id` must be the one asked for. */
const MemberSchema = z.object({ user: z.object({ id: z.string() }) });

/** The caller's Discord user id, or null when they never signed in with Discord. */
export async function discordAccountId(userId: string): Promise<string | null> {
  const rows = await db.execute<{ accountId: string }>(sql`
    SELECT "accountId" FROM account
    WHERE "userId" = ${userId} AND "providerId" = 'discord'
    LIMIT 1`);
  return rows.rows[0]?.accountId ?? null;
}

/** true = in the guild, false = not, null = could not tell (ask anyway). */
export async function isGuildMember(discordUserId: string): Promise<boolean | null> {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  const guildId = process.env.DISCORD_GUILD_ID?.trim();
  if (!token || !guildId) return null;
  try {
    const res = await fetch(
      `https://discord.com/api/v10/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(discordUserId)}`,
      { headers: { Authorization: `Bot ${token}` }, cache: "no-store", signal: AbortSignal.timeout(MEMBER_TIMEOUT_MS) },
    );
    if (res.status === 404) return false;
    if (!res.ok) return null;
    const parsed = MemberSchema.safeParse(await res.json());
    return parsed.success && parsed.data.user.id === discordUserId ? true : null;
  } catch {
    return null;
  }
}
