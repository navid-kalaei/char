// The ONE declaration of `.visual/fixtures.json`, the manifest `npm run
// seed:visual` writes and the visual crawl reads (docs/testing/visual-regression.md
// §4.3). The seed builds a `Manifest`; every reader goes through `readManifest()`,
// which parses rather than trusts it (fragility rule 4: a file on disk is an
// external boundary).
//
// Relative imports only, so this loads under scripts/ts-register.mjs (the seed)
// and under Playwright's loader (the crawl) alike.

import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

export const MANIFEST_PATH = path.join(process.cwd(), ".visual", "fixtures.json");

const instant = z.object({ iso: z.string(), epochMs: z.number() });
const account = z.object({
  email: z.string(),
  handle: z.string(),
  userRef: z.string(),
  profileUrl: z.string(),
  totpSecret: z.string().optional(),
  backupCodes: z.array(z.string()).optional(),
});

// No wall-clock field: a re-run must rewrite it byte-identically.
export const manifestSchema = z.object({
  /** The pinned display instant: the server renders against it (CHAR_FAKE_NOW),
   *  and the crawl pins the browser to it too (page.clock.setFixedTime). */
  displayNow: instant,
  /** The absolute instant most seeded rows are stamped at. */
  anchor: instant.extend({ daysBeforeDisplay: z.number() }),
  password: z.string(),
  accounts: z.object({ rich: account, empty: account, admin: account }),
  /** Signed-in URLs (stable across a --reset: these refs are fixed ids). */
  privateUrls: z.object({
    characters: z.array(z.string()),
    chats: z.array(z.string()),
    personas: z.array(z.string()),
    lorebooks: z.array(z.string()),
    images: z.array(z.string()),
    /** `/studio` and each session by ref — never the redirect-only `/studio/<characterRef>`. */
    studio: z.array(z.string()),
    /** The idea, its spark + cast pages, and one URL per cast member. */
    ideas: z.array(z.string()),
  }),
  /** Public URLs. `published_*.public_id` is a PK with version rows FK'd to it,
   *  so it keeps its minted value and lives HERE rather than being predictable. */
  publicUrls: z.object({
    character: z.string().nullable(),
    story: z.string().nullable(),
    persona: z.string().nullable(),
    images: z.array(z.string()),
    tags: z.array(z.string()),
  }),
  /** Admin detail pages, each pointed at a fixture row that renders it. */
  adminUrls: z.object({
    user: z.string(),
    userChats: z.string(),
    userChat: z.string(),
    billingUser: z.string(),
    moderationItem: z.string().nullable(),
    analyticsCharacter: z.string(),
    analyticsModel: z.string(),
    promptTask: z.string(),
    promoCampaign: z.string(),
  }),
});

export type Manifest = z.infer<typeof manifestSchema>;

/** The manifest, parsed. Throws a one-line, actionable error when it is
 *  missing or stale — never a stack trace into a zod dump. */
export function readManifest(): Manifest {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  } catch {
    throw new Error(`${path.relative(process.cwd(), MANIFEST_PATH)} is missing or unreadable — run \`npm run seed:visual\` first`);
  }
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(
      `${path.relative(process.cwd(), MANIFEST_PATH)} does not match the current shape` +
        ` (${first ? `${first.path.join(".")}: ${first.message}` : "invalid"}) — run \`npm run seed:visual\``,
    );
  }
  return parsed.data;
}
