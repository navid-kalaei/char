import { readDoc, writeDoc } from "./db/doc-store";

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

const TABLE = "user_imported_characters";

interface TrustStore {
  importedIds: string[];
}

function isSafeId(id: string): boolean {
  return Boolean(id) && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}

async function readStore(userId: string): Promise<TrustStore> {
  const parsed = await readDoc<Partial<TrustStore>>(TABLE, userId);
  return { importedIds: Array.isArray(parsed?.importedIds) ? parsed!.importedIds : [] };
}

async function writeStore(userId: string, store: TrustStore): Promise<void> {
  await writeDoc(TABLE, userId, store);
}

/** Record a character as imported (→ untrusted for prompt overrides). */
export async function markImported(userId: string, id: string): Promise<void> {
  if (!isSafeId(id)) return;
  const store = await readStore(userId);
  if (!store.importedIds.includes(id)) {
    store.importedIds.push(id);
    await writeStore(userId, store);
  }
}

/** True when the character was imported and must not drive prompt overrides. */
export async function isImported(userId: string, id: string): Promise<boolean> {
  if (!isSafeId(id)) return true; // unknown/odd id → safe default
  const store = await readStore(userId);
  return store.importedIds.includes(id);
}

/** Drop an id from the registry — used after a hard delete. */
export async function removeFromImported(userId: string, id: string): Promise<void> {
  const store = await readStore(userId);
  const next = store.importedIds.filter((x) => x !== id);
  if (next.length !== store.importedIds.length) {
    await writeStore(userId, { importedIds: next });
  }
}
