// Managed inference: dedicated SillyTavern accounts that hold char's OWN
// provider keys. Metered/managed turns run as one of THESE accounts instead of
// the user's, so char's keys never land in any per-user ST data dir. The wallet
// is still metered against the real session userId (the caller passes it to the
// gate/settle) — only the ST identity used for the upstream call differs.
//
// One ST account PER NAMED CREDENTIAL (`char-cred-<name>`). ST resolves a
// provider key strictly from the per-account stored secret (SECRET_KEYS.* —
// e.g. OPENROUTER = "api_key_openrouter"), so two backends using the SAME
// provider with DIFFERENT keys can't share one account without clobbering each
// other's secret. A separate account per credential gives clean isolation, lets
// concurrent turns on different credentials run without racing the secret write,
// and keeps every key inside ST's secret store (never the browser, never a
// per-user dir). See lib/billing/char-catalog for where credentials are defined.

import { stAdmin, stForUser, type StClient } from "../st";
import { stPassword } from "../auth/st-provision";
import { getProvider } from "../providers";
import type { CharCredential } from "./char-catalog";

/** Namespace for deriving managed-account ST passwords (HMAC of ST_USER_SECRET,
 * same scheme as per-user passwords). Not a real user id. */
const MANAGED_PASSWORD_SEED = " char-managed-account";

/** Deterministic ST handle for a named credential. Real char user handles are
 * `char-<random>`; `char-cred-<name>` is reserved and can't collide. */
function credHandle(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  return `char-cred-${slug}`.slice(0, 64);
}

function credStPassword(name: string): string {
  return stPassword(`${MANAGED_PASSWORD_SEED}:cred:${name}`);
}

interface StUserEntry {
  handle: string;
}

async function accountExists(handle: string): Promise<boolean> {
  try {
    const users = await stAdmin().postJson<StUserEntry[]>("/api/users/get", {});
    return Array.isArray(users) && users.some((u) => u?.handle === handle);
  } catch {
    return false;
  }
}

// Provision once per process PER CREDENTIAL: create the ST account if absent and
// (re)write the provider secret. Secret write is idempotent, so a rotated key
// takes effect on the next process start. Memoize the promise (per name) so
// concurrent turns on the same credential share it; reset on error to retry.
const credProvisions = new Map<string, Promise<void>>();

function provisionCredential(cred: CharCredential): Promise<void> {
  let pending = credProvisions.get(cred.name);
  if (!pending) {
    pending = (async () => {
      const provider = getProvider(cred.provider);
      if (!provider?.secretKey)
        throw new Error(`Char credential "${cred.name}": provider "${cred.provider}" has no key slot`);
      const handle = credHandle(cred.name);
      const password = credStPassword(cred.name);
      if (!(await accountExists(handle))) {
        try {
          await stAdmin().postJson("/api/users/create", {
            handle,
            name: `char ${cred.name}`,
            password,
            admin: false,
          });
        } catch (err) {
          // Lost a create race / already exists — fine if it now exists.
          if (!(await accountExists(handle))) throw err;
        }
      }
      // Store (or refresh) this credential's key on its dedicated account.
      await stForUser(handle, password).postJson("/api/secrets/write", {
        key: provider.secretKey,
        value: cred.apiKey,
        label: `char-cred-${cred.name}`,
      });
    })().catch((err) => {
      credProvisions.delete(cred.name);
      throw err;
    });
    credProvisions.set(cred.name, pending);
  }
  return pending;
}

/** An ST client authenticated as the managed account for a named credential,
 * with that credential's provider key provisioned. Use for the upstream call of
 * a Char-catalog backend attempt. */
export async function stForCredential(cred: CharCredential): Promise<StClient> {
  await provisionCredential(cred);
  return stForUser(credHandle(cred.name), credStPassword(cred.name));
}
