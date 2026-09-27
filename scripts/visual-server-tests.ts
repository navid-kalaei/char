// Pins the one guard in scripts/lib/visual-server.ts that protects the user's
// data: visualDatabaseUrl() must REFUSE the dev database, however it is spelled.
// Pure — no database, no .env.local, no server.
//
//   npm run test:visual-server

import assert from "node:assert/strict";

import { visualDatabaseUrl } from "./lib/visual-server.ts";

const DEV = "postgresql://char:pw@127.0.0.1:55432/char";
let n = 0;
const refuses = (visual: string | undefined, dev: string | undefined, why: string): void => {
  assert.throws(() => visualDatabaseUrl({ visualUrl: visual, devUrl: dev }), /refusing the dev database/, why);
  n++;
};
const allows = (visual: string | undefined, dev: string | undefined, expected: string): void => {
  assert.equal(visualDatabaseUrl({ visualUrl: visual, devUrl: dev }), expected);
  n++;
};

// Derived from the dev URL: same server, the program's own database.
allows(undefined, DEV, "postgresql://char:pw@127.0.0.1:55432/char_visual");
allows("", DEV, "postgresql://char:pw@127.0.0.1:55432/char_visual");
// CI: no .env.local, an explicit URL.
allows("postgresql://u:p@db:5432/char_visual", undefined, "postgresql://u:p@db:5432/char_visual");
// Another database, or the same name on another server, is fine.
allows("postgresql://char:pw@127.0.0.1:55432/other", DEV, "postgresql://char:pw@127.0.0.1:55432/other");
allows("postgresql://char:pw@127.0.0.1:55433/char", DEV, "postgresql://char:pw@127.0.0.1:55433/char");

// The dev database, however it is spelled: verbatim, loopback alias, other
// credentials, query string.
refuses(DEV, DEV, "verbatim");
refuses("postgresql://char:pw@localhost:55432/char", DEV, "localhost alias");
refuses("postgres://someone:else@[::1]:55432/char?sslmode=disable", DEV, "::1 + other creds + query");
refuses("postgresql://x@localhost/char", "postgresql://y@127.0.0.1:5432/char", "default port");

// No way to derive a URL at all.
assert.throws(() => visualDatabaseUrl({ visualUrl: undefined, devUrl: undefined }), /set VISUAL_DATABASE_URL/);
n++;

console.log(`✓ visual-server: ${n} database-URL checks pass`);
