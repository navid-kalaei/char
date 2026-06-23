import { readDoc, mutateDoc } from "./db/doc-store";

/**
 * Persistent mapping from an admin's source card to its published copy in the
 * public-library account. Keys are `sourceUserId:sourceCharacterId`, values are
 * the public copy's character id — drives "Published" state and republish/
 * unpublish. A single global registry keyed by the library account id.
 */

// Mirrors publicLibraryUserId() in public-library.ts — read directly from env
// here (never request input) to avoid a module cycle between the two files.
function libraryUserId(): string | null {
  return process.env.PUBLIC_LIBRARY_USER_ID || null;
}

const TABLE = "publish_map";

interface PublishMapStore {
  /** `${sourceUserId}:${sourceCharacterId}` → public copy's character id */
  published: Record<string, string>;
}

function isSafeId(id: string): boolean {
  return Boolean(id) && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}

function mapKey(sourceUserId: string, sourceCharacterId: string): string {
  if (!isSafeId(sourceUserId) || !isSafeId(sourceCharacterId)) {
    throw new Error("Invalid id");
  }
  return `${sourceUserId}:${sourceCharacterId}`;
}

/** The full mapping. Empty when no library account is configured. */
export async function readPublishMap(): Promise<Record<string, string>> {
  const libUserId = libraryUserId();
  if (!libUserId) return {};
  const parsed = await readDoc<Partial<PublishMapStore>>(TABLE, libUserId);
  return parsed?.published && typeof parsed.published === "object" ? parsed.published : {};
}

// Atomic read-modify-write of the global mapping, so two concurrent
// publish/unpublish requests can't clobber each other's entries.
function mutatePublishMap(
  fn: (published: Record<string, string>) => Record<string, string>
): Promise<void> {
  const libUserId = libraryUserId();
  if (!libUserId) throw new Error("Public library account is not configured");
  return mutateDoc<PublishMapStore>(TABLE, libUserId, (cur) => {
    const published =
      cur?.published && typeof cur.published === "object" ? cur.published : {};
    return { published: fn(published) };
  }).then(() => undefined);
}

/** The published copy's id for a source card, or null when never published. */
export async function getPublishedId(
  sourceUserId: string,
  sourceCharacterId: string
): Promise<string | null> {
  const map = await readPublishMap();
  return map[mapKey(sourceUserId, sourceCharacterId)] ?? null;
}

export async function setPublished(
  sourceUserId: string,
  sourceCharacterId: string,
  publicCharacterId: string
): Promise<void> {
  if (!isSafeId(publicCharacterId)) throw new Error("Invalid character id");
  const key = mapKey(sourceUserId, sourceCharacterId);
  await mutatePublishMap((map) => ({ ...map, [key]: publicCharacterId }));
}

export async function removePublished(
  sourceUserId: string,
  sourceCharacterId: string
): Promise<void> {
  const key = mapKey(sourceUserId, sourceCharacterId);
  await mutatePublishMap((map) => {
    const { [key]: _removed, ...rest } = map;
    return rest;
  });
}
