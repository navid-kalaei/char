// Staging smoke login — mint a browser session for the SEEDED smoke user on
// staging, so agents/operators can drive staging E2E (browse passes, in-sheet
// payment smokes) without fighting Turnstile + required email verification.
//
// What it does (idempotent):
//   1. Over SSH (root@<prod-host> → docker exec char-staging-postgres psql),
//      upsert the well-known smoke user  smoke-agent@char.local  — verified,
//      onboarded (birthdate/gender/handle), NO admin role — plus one seeded
//      character (short_id smkagentchar) so /studio works.
//   2. Insert a fresh 12h session row and sign its token locally with
//      staging's BETTER_AUTH_SECRET (decrypted from .env.staging.enc) using
//      better-auth's cookie scheme: encodeURIComponent(token + "." +
//      base64(HMAC-SHA256(secret, token))).
//   3. Print ready-to-paste curl/browse lines (Cloudflare Access service-token
//      headers from .env.local ride along — see .env.local.example).
//
// Wallet is deliberately left alone (usually $0 — the zero-balance queue is
// the interesting smoke state). Sessions expire on their own; the user row is
// permanent by design. Full context: docs/operations/staging-smoke-access.md.
//
//   npm run staging:smoke-user
//
// Requires: sops + the age key (same as env:edit), SSH access to the host
// (ssh-add --apple-load-keychain after a reboot), CF_ACCESS_* in .env.local.

import { execFileSync } from "node:child_process";
import { randomBytes, createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const SSH_HOST = process.env.CHAR_STAGING_SSH; // e.g. root@<staging-host>
if (!SSH_HOST) throw new Error("Set CHAR_STAGING_SSH (e.g. root@<staging-host>)");
const PG_CONTAINER = process.env.CHAR_STAGING_PG ?? "char-staging-postgres";
const BASE = "https://staging.char.chat";

const USER_ID = "smoke-agent-usr-000000000001";
const EMAIL = "smoke-agent@char.local";
const HANDLE = "smokeagent";
const CARD_ID = "smokeagentcard1";
const LINEAGE_ID = "smoke-agent-lin-1";
const CHAR_SHORT_ID = "smkagentchar"; // 12 chars, humane-id alphabet (no 0/1/l/o)
const SESSION_HOURS = 12;

function parseEnv(raw) {
  const out = {};
  for (const line of raw.split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return out;
}
const envFile = (path) => parseEnv(readFileSync(path, "utf8"));

const staging = parseEnv(
  execFileSync(
    "sops",
    ["-d", "--input-type", "dotenv", "--output-type", "dotenv", ".env.staging.enc"],
    { encoding: "utf8" }
  )
);
const secret = staging.BETTER_AUTH_SECRET;
if (!secret) {
  console.error("✗ BETTER_AUTH_SECRET not found in .env.staging.enc");
  process.exit(1);
}

const token = randomBytes(24).toString("hex"); // hex → SQL-literal safe
const sessionId = randomUUID();

// Idempotent seed + fresh session. Every literal below is fixed or hex — no
// interpolation of anything user-controlled.
const sql = `
INSERT INTO "user" (id, short_id, name, email, "emailVerified", "createdAt", "updatedAt",
                    birthdate, gender, handle)
VALUES ('${USER_ID}', 'smkagentuser', 'Smoke Agent', '${EMAIL}', true, now(), now(),
        '1990-01-01', 'female', '${HANDLE}')
ON CONFLICT (id) DO UPDATE
  SET "emailVerified" = true, birthdate = '1990-01-01',
      gender = 'female', handle = '${HANDLE}', "updatedAt" = now();

INSERT INTO character_card (card_id, card, avatar_hash, created_at)
VALUES ('${CARD_ID}',
        '{"name":"Smoke Subject","spec":"chara_card_v3","description":"seeded staging smoke-test character"}',
        NULL, (extract(epoch from now())*1000)::bigint)
ON CONFLICT (card_id) DO NOTHING;

INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, tags_override, added_at)
VALUES ('${LINEAGE_ID}', '${CHAR_SHORT_ID}', '${USER_ID}', '${CARD_ID}', 'created', NULL,
        (extract(epoch from now())*1000)::bigint)
ON CONFLICT (id) DO NOTHING;

INSERT INTO character_lineage_history (lineage_id, card_id, seq, at)
VALUES ('${LINEAGE_ID}', '${CARD_ID}', 1, (extract(epoch from now())*1000)::bigint)
ON CONFLICT DO NOTHING;

INSERT INTO session (id, token, "userId", "expiresAt", "createdAt", "updatedAt", "ipAddress", "userAgent")
VALUES ('${sessionId}', '${token}', '${USER_ID}',
        now() + interval '${SESSION_HOURS} hours', now(), now(), NULL, 'staging-smoke-user.mjs');

DELETE FROM session WHERE "userId" = '${USER_ID}' AND "expiresAt" < now();
`;

console.log(`Seeding smoke user on ${SSH_HOST} → ${PG_CONTAINER}…`);
execFileSync("ssh", ["-o", "BatchMode=yes", SSH_HOST, `docker exec -i ${PG_CONTAINER} psql -U char -d char -v ON_ERROR_STOP=1`], {
  input: sql,
  stdio: ["pipe", "ignore", "inherit"],
});

// better-auth signed cookie (cookiePrefix "char" — auth.ts advanced.cookiePrefix): value = encodeURIComponent(`${token}.${b64 hmac}`)
const sig = createHmac("sha256", secret).update(token).digest("base64");
const cookieValue = encodeURIComponent(`${token}.${sig}`);
const cookie = `__Secure-char.session_token=${cookieValue}`;

const local = envFile(".env.local");
const cfId = local.CF_ACCESS_CLIENT_ID ?? "<CF_ACCESS_CLIENT_ID>";
const cfSecret = local.CF_ACCESS_CLIENT_SECRET ?? "<CF_ACCESS_CLIENT_SECRET>";

console.log(`\n✓ session minted for ${EMAIL} (expires in ${SESSION_HOURS}h)\n`);
console.log("curl:");
console.log(`  curl -H "CF-Access-Client-Id: ${cfId}" \\\n       -H "CF-Access-Client-Secret: ${cfSecret.slice(0, 6)}…" \\\n       -H "Cookie: ${cookie}" \\\n       ${BASE}/api/auth/get-session`);
console.log("\nbrowse:");
console.log(`  $B header "CF-Access-Client-Id:<from .env.local>"`);
console.log(`  $B header "CF-Access-Client-Secret:<from .env.local>"`);
console.log(`  $B cookie "${cookie}"        # after a first goto ${BASE}`);
console.log(`  $B goto ${BASE}/studio/${CHAR_SHORT_ID}`);
console.log(`\nCOOKIE=${cookie}`);
