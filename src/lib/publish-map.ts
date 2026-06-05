import { promises as fs } from "fs";
import { userDataDir, userDataPath } from "./user-paths";

/**
 * Persistent mapping from an admin's source card to its published copy in the
 * public-library account. Publishing copies the card PNG into the library
 * account (importCardFile), and the copy gets a brand-new id there — without
 * this registry there is no way to render "Published" state or know which
 * public copy to replace/archive on republish/unpublish.
 *
 * The store lives under the LIBRARY account's data dir (not the admin's), so
 * it is a single global registry that works across multiple admins. Keys are
 * `sourceUserId:sourceCharacterId`, values are the public copy's character id.
 * Same atomic tmp+rename JSON-file pattern as character-archive.ts.
 */

// Mirrors publicLibraryUserId() in public-library.ts — read directly from env
// here (never request input) to avoid a module cycle between the two files.
function libraryUserId(): string | null {
  return process.env.PUBLIC_LIBRARY_USER_ID || null;
}

const storePath = (libUserId: string) => userDataPath(libUserId, "published-map.json");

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
  try {
    const raw = await fs.readFile(storePath(libUserId), "utf-8");
    const parsed = JSON.parse(raw) as Partial<PublishMapStore>;
    return parsed.published && typeof parsed.published === "object" ? parsed.published : {};
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
}

async function writePublishMap(published: Record<string, string>): Promise<void> {
  const libUserId = libraryUserId();
  if (!libUserId) throw new Error("Public library account is not configured");
  await fs.mkdir(userDataDir(libUserId), { recursive: true });
  const target = storePath(libUserId);
  const tmp = `${target}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ published }, null, 2), "utf-8");
  await fs.rename(tmp, target);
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
  const map = await readPublishMap();
  if (map[key] !== publicCharacterId) {
    await writePublishMap({ ...map, [key]: publicCharacterId });
  }
}

export async function removePublished(
  sourceUserId: string,
  sourceCharacterId: string
): Promise<void> {
  const key = mapKey(sourceUserId, sourceCharacterId);
  const map = await readPublishMap();
  if (key in map) {
    const { [key]: _removed, ...rest } = map;
    await writePublishMap(rest);
  }
}
