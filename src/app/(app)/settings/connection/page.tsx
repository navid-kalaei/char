import { requireUserId } from "@/lib/auth/current-user";
import { readSettings, redactSettingsForClient, secretFlags } from "@/lib/settings/settings";
import { readMaskedSecrets } from "@/lib/connection/secrets";
import { loadInitialChar } from "@/lib/connection/char-panel";
import { ConnectionForm } from "./connection-form";

export const dynamic = "force-dynamic";

/** Best-effort read of which provider keys are saved for THIS user (masked).
 *  Scoped out of audit #26: a failure hides the "key saved" chips (degrades to
 *  "add a key"), not to a scary money-gone state, so the empty fallback is safe. */
async function readKeyState(userId: string) {
  try {
    return await readMaskedSecrets(userId);
  } catch {
    return {};
  }
}

export default async function ConnectionPage() {
  const userId = await requireUserId();
  const [settings, keyState] = await Promise.all([readSettings(userId), readKeyState(userId)]);
  const flags = secretFlags(settings);
  const safe = redactSettingsForClient(settings);
  const safeConnection = safe.connection;
  const initialChar = await loadInitialChar(userId, safeConnection.source);

  // A <section>, not a <main>: since the URL redesign this page lives under
  // /settings and inherits the hub's layout, which owns the <main>, the H1 and
  // the tab bar (§13). Same shape as /settings/usage.
  return (
    <section className="space-y-4">
      <header className="space-y-1">
        <h2 className="text-lg font-semibold">Connection</h2>
        <p className="text-sm text-muted-foreground">
          Bring your own key. Pick a provider, paste your API key, test it, and choose a
          model. Char keeps your key server-side — never in the browser.
        </p>
      </header>
      <ConnectionForm
        initial={safeConnection}
        profiles={safe.connectionProfiles}
        activeProfileId={safe.activeProfileId}
        keyState={keyState}
        proxyPasswordSet={flags.proxyPasswordSet}
        initialChar={initialChar}
      />
    </section>
  );
}
