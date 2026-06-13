import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { readSettings, redactSettingsForClient, secretFlags } from "@/lib/settings";
import { stForCurrentUser } from "@/lib/auth/st-provision";
import { Button } from "@/components/ui/button";
import { ConnectionForm } from "./connection-form";

export const dynamic = "force-dynamic";

interface SecretState {
  id: string;
  value: string;
  label: string;
  active: boolean;
}

/** Best-effort read of which provider keys are saved in THIS user's ST store. */
async function readKeyState(userId: string): Promise<Record<string, SecretState[] | null>> {
  try {
    const st = await stForCurrentUser(userId);
    const res = await st.fetch("/api/secrets/read", { method: "POST", body: {} });
    if (!res.ok) return {};
    return (await res.json()) as Record<string, SecretState[] | null>;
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

  return (
    <main className="container mx-auto max-w-3xl py-10">
      <div className="mb-6">
        <Link href="/library">
          <Button variant="ghost" size="sm">
            ← My characters
          </Button>
        </Link>
      </div>
      <header className="mb-8 space-y-1 border-b pb-6">
        <h1 className="text-3xl font-semibold tracking-tight">Connection</h1>
        <p className="text-sm text-muted-foreground">
          Bring your own key. Pick a provider, paste your API key, test it, and choose a
          model. Loob keeps your key server-side — never in the browser.
        </p>
      </header>
      <ConnectionForm
        initial={safeConnection}
        profiles={safe.connectionProfiles}
        activeProfileId={safe.activeProfileId}
        keyState={keyState}
        proxyPasswordSet={flags.proxyPasswordSet}
      />
    </main>
  );
}
