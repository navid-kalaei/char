import { requireUserId } from "@/lib/auth/current-user";
import { readSettings, redactSettingsForClient, secretFlags } from "@/lib/settings";
import { readMaskedSecrets } from "@/lib/secrets";
import { getProvider } from "@/lib/providers";
import { getPublicCatalog } from "@/lib/billing/char-catalog";
import { getBalance } from "@/lib/billing/wallet";
import { MICRO_PER_USD } from "@/lib/usage-pricing";
import { ConnectionForm } from "./connection-form";

export const dynamic = "force-dynamic";

/** Best-effort read of which provider keys are saved for THIS user (masked). */
async function readKeyState(userId: string) {
  try {
    return await readMaskedSecrets(userId);
  } catch {
    return {};
  }
}

/** When the active source is the managed (Char) provider, prefetch the catalog
 *  + balance server-side so the form renders them on first paint (FE-12). */
async function readInitialChar(userId: string, source: string) {
  if (getProvider(source)?.managed !== true) return undefined;
  const [models, balance] = await Promise.all([
    getPublicCatalog().catch(() => []),
    getBalance(userId).catch(() => null),
  ]);
  return {
    models,
    availableUsd: balance ? balance.availableMicro / MICRO_PER_USD : null,
  };
}

export default async function ConnectionPage() {
  const userId = await requireUserId();
  const [settings, keyState] = await Promise.all([readSettings(userId), readKeyState(userId)]);
  const flags = secretFlags(settings);
  const safe = redactSettingsForClient(settings);
  const safeConnection = safe.connection;
  const initialChar = await readInitialChar(userId, safeConnection.source);

  return (
    <main className="container mx-auto max-w-3xl py-10">
      <header className="mb-8 space-y-1 border-b pb-6">
        <h1 className="text-3xl font-semibold tracking-tight">Connection</h1>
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
    </main>
  );
}
