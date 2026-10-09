import { and, eq } from "drizzle-orm";
import { db, characterLineage } from "@/db/index";
import { idSetStore } from "@/lib/db/id-set-store";

/**
 * Which characters are *someone else's card* — imported (upload / URL) or copied
 * from the public catalog (Discover clone, remix, chat fork) — rather than
 * authored in char's own create flow.
 *
 * Why it exists: the Character Card V2 spec has two fields — `system_prompt` and
 * `post_history_instructions` — that, with `preferCardPrompts` on (the default),
 * HIJACK the operator's system/jailbreak prompt slots (see prompt-composer.ts).
 * For a card the user wrote themselves that's fine; for an untrusted imported
 * card it's a direct prompt-injection channel into the operator's policy. We
 * therefore "demote" those fields for imported characters: the composer still
 * renders them as ordinary labeled character blocks, but they no longer replace
 * the operator prompt or take the final-word jailbreak position.
 *
 * The primary signal is the lineage's own `source`: anything but "created" is
 * untrusted. It is written in the same INSERT as the lineage and never updated,
 * so every copy path — present and future, create and reuse, legacy rows
 * included — is covered with no separate write that could fail open (audit S1:
 * forks/remixes/clones minted `source = "public"` lineages nobody marked).
 * The `character_imported` id-set is the secondary signal: membership still
 * demotes any lineage (an explicit mark). A card authored in the create flow is
 * in neither, so it keeps full override power.
 */

const store = idSetStore("character_imported");

function isSafeId(id: string): boolean {
  return Boolean(id) && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}

/** Record a character as imported (→ untrusted for prompt overrides). */
export async function markImported(userId: string, id: string): Promise<void> {
  if (!isSafeId(id)) return;
  await store.add(userId, id);
}

/** True when the character is someone else's card and must not drive prompt overrides. */
export async function isImported(userId: string, id: string): Promise<boolean> {
  if (!isSafeId(id)) return true; // unknown/odd id → safe default
  const rows = await db
    .select({ source: characterLineage.source })
    .from(characterLineage)
    .where(and(eq(characterLineage.userId, userId), eq(characterLineage.id, id)))
    .limit(1);
  const source = rows[0]?.source;
  if (source !== undefined && source !== "created") return true;
  return store.has(userId, id);
}

/** Drop an id from the registry — used after a hard delete. */
export async function removeFromImported(userId: string, id: string): Promise<void> {
  await store.remove(userId, id);
}
