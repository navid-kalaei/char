// Static guard: NO community URL is spelled outside `src/lib/community/urls.ts`.
//
//   npm run test:community-urls
//
// Architecture §7.1 makes one builder module the single emission point for every
// public path — "every internal link, OG card, share sheet, and sitemap entry
// goes through it, never a hand-built path (fragility rule 3)". That rule has no
// teeth without a check: slice 8 found FOUR live bypasses that had accumulated
// across slices 3a–6c (a persona link, a catalog `url` field, and two `/start/`
// paths), and every one of them emitted a BARE id where the builder emits the
// slugged canonical — so each was a needless 308 on a hot link.
//
// The three things it flags:
//   1. a DYNAMIC path built by hand — `` `/c/${id}` `` and friends. This is the
//      slug-emission bug class: the interpolation is exactly where a name would
//      have gone.
//   2. a bare literal for one of the fixed routes that HAS a named constant
//      (`/i` the gallery, `/favorites`, `/inbox`, `/chats`, `/characters`,
//      `/ideas`) — plus the retired spellings `/gallery`, `/library`, `/import`
//      and `/connection`, which must fail loudly rather than 404 in production.
//   3. ANY `/api/…` path outside `lib/api-urls.ts` (the API URL redesign,
//      url-inventory.md §10 A12). The API surface was the last third with no
//      single emission point at all: 225 hand-spelled literals across 100+ files
//      against 123 route files, so renaming a route meant hunting call sites.
//      See API_FAMILIES below for why it matches families rather than `/api/`.
//
// ESCAPE HATCH: a scoped `// url-guard-ok: <reason>` comment on the line or the
// line above, same posture as a scoped eslint-disable.
//
// ponytail: line-level regex over the source, not an AST pass. It cannot see a
// path assembled across two statements; it catches the shape that actually
// shipped four times. Upgrade to ts-morph the day one slips through.

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC = path.join(ROOT, "src");

/**
 * Files that are ALLOWED to spell a community path:
 *   • urls.ts — it is the definition;
 *   • images/urls.ts — same role for `/img/<hash>`;
 *   • proxy.ts — deliberately a dependency-free leaf (importing lib code into
 *     middleware drags the whole module graph into the edge bundle); its inline
 *     prefixes carry a comment saying exactly that.
 */
const ALLOW = new Set([
  path.join(SRC, "lib", "community", "urls.ts"),
  path.join(SRC, "lib", "images", "urls.ts"),
  // The private-surface twin (humane short-id URLs): /chats, /characters,
  // /ideas, /personas, /lorebooks are spelled ONLY there.
  path.join(SRC, "lib", "app-urls.ts"),
  // The API twin: every `/api/…` path is spelled ONLY there.
  path.join(SRC, "lib", "api-urls.ts"),
  path.join(SRC, "proxy.ts"),
]);

/** `/c/${…}` — a dynamic public OR private app path assembled by hand. The
 *  private half tracks the post-redesign namespaces: `chats` (index, import and
 *  rooms in one tree), `ideas` (the creator, no longer under `/characters`). */
const DYNAMIC = /["'`]\/(c|s|p|u|t|i|img|start|chats|characters|ideas|images|personas|lorebooks|studio)\/\$\{/;
/** A fixed route with a named constant in urls.ts / app-urls.ts. `/i` is the
 *  image namespace root (GALLERY_PATH); `/gallery`, `/library`, `/import` and
 *  `/connection` are RETIRED spellings, kept here so a stale link fails loudly
 *  with the same "import the builder" advice rather than 404ing in production. */
const LITERAL =
  /["'`]\/(i|s|gallery|favorites|inbox|chats|characters|characters\/new|ideas|images|library|import|connection)["'`]/;

/**
 * Any `/api/…` path spelled outside `lib/api-urls.ts` (the API URL redesign,
 * url-inventory.md §10 A12). This was the last untested third of the URL
 * surface: 225 hand-spelled literals across 100+ files against 123 route files,
 * so a route rename was a call-site hunt rather than a builder edit.
 *
 * Matched on the FAMILY, not a bare `/api/`, because two `/api/` paths in this
 * tree are somebody else's: Langfuse's ingestion API (`/api/public/*`, an
 * absolute URL against LANGFUSE_HOST) and SillyTavern's `/api/backends/*`.
 * Neither is ours to build, so neither belongs in the builder — listing our own
 * families keeps the guard from demanding a builder for a foreign host's route.
 * `auth` is absent for the same reason in reverse: `/api/auth/[...all]` is
 * framework-owned (A11) and reached through the Better Auth client, never a path.
 */
const API_FAMILIES = [
  "admin", "analytics", "avatar", "avatars", "billing", "char-models", "characters",
  "chat", "chat-sessions", "chats", "community", "connection", "health", "ideas",
  "images", "import", "lorebooks", "models", "moments", "onboarding", "personas", "promo",
  "public-avatar", "public-avatars", "settings", "studio", "tasks", "tokens", "usage",
];
// The trailing class is what keeps `/api/characters` from also matching
// `/api/charactersomething`: the family must END there — at a closing quote, a
// `/`, a `?`, or the `$` of an interpolation.
const API_LITERAL = new RegExp(`["'\`]/api/(${API_FAMILIES.join("|")})["'\`/?$]`);

const OK_COMMENT = /url-guard-ok/;

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

let checked = 0;
const hits = [];

for (const file of walk(SRC)) {
  if (ALLOW.has(file)) continue;
  checked++;
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    // A path inside a comment is documentation, not emission.
    const code = line.replace(/^\s*(\/\/|\*|\/\*).*$/, "");
    if (!code.trim()) return;
    if (OK_COMMENT.test(line) || OK_COMMENT.test(lines[i - 1] ?? "")) return;
    const what = DYNAMIC.test(code)
      ? "a hand-built dynamic community/app path"
      : LITERAL.test(code)
        ? "a bare literal for a named community route"
        : API_LITERAL.test(code)
          ? "a hand-spelled /api/… path"
          : null;
    if (what) hits.push({ file: path.relative(ROOT, file), line: i + 1, what, code: code.trim() });
  });
}

console.log(`\nCommunity URL emission — scanning ${checked} source files\n`);
for (const h of hits) {
  console.log(`  \x1b[31m✗\x1b[0m ${h.file}:${h.line} — ${h.what}`);
  console.log(`      ${h.code}`);
}
if (hits.length) {
  console.log(
    `\n\x1b[31m${hits.length} bypass(es)\x1b[0m — import the builder from ` +
      `@/lib/community/urls (public), @/lib/app-urls (private) or ` +
      `@/lib/api-urls (API) instead (architecture §7.1).\n`,
  );
  process.exit(1);
}
console.log(
  `\x1b[32m✓ every community/app URL goes through lib/community/urls.ts / lib/app-urls.ts\x1b[0m\n`,
);
