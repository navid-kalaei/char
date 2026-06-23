import { idSetStore } from "./db/id-set-store";

/**
 * Per-user registry of characters that were *imported* from an external source
 * (upload / URL / cloned from Discover) rather than authored in char's own
 * create flow.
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
 * Membership here means "untrusted for overrides". Absence means trusted — so a
 * card created via the char create flow (never recorded here) keeps full
 * override power. Legacy cards imported before this registry existed are absent
 * and thus treated as trusted; re-importing any card re-marks it.
 */

const store = idSetStore("user_imported_characters", "importedIds");

function isSafeId(id: string): boolean {
  return Boolean(id) && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}

/** Record a character as imported (→ untrusted for prompt overrides). */
export async function markImported(userId: string, id: string): Promise<void> {
  if (!isSafeId(id)) return;
  await store.add(userId, id);
}

/** True when the character was imported and must not drive prompt overrides. */
export async function isImported(userId: string, id: string): Promise<boolean> {
  if (!isSafeId(id)) return true; // unknown/odd id → safe default
  return store.has(userId, id);
}

/** Drop an id from the registry — used after a hard delete. */
export async function removeFromImported(userId: string, id: string): Promise<void> {
  await store.remove(userId, id);
}
