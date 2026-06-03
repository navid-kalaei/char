import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { readSettings, redactSettingsForClient } from "@/lib/settings";
import { Button } from "@/components/ui/button";
import { SettingsForm } from "./settings-form";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const userId = await requireUserId();
  // Redact write-only secrets before they ever reach this client component.
  const settings = redactSettingsForClient(await readSettings(userId));
  return (
    <main className="container mx-auto max-w-3xl py-10">
      <div className="mb-6 flex items-center justify-between">
        <Link href="/library">
          <Button variant="ghost" size="sm">
            ← My characters
          </Button>
        </Link>
        <div className="flex items-center gap-2">
          <Link href="/settings/account">
            <Button variant="outline" size="sm">
              Account →
            </Button>
          </Link>
          <Link href="/connection">
            <Button variant="outline" size="sm">
              Connection & model →
            </Button>
          </Link>
        </div>
      </div>
      <header className="mb-8 space-y-1 border-b pb-6">
        <h1 className="text-3xl font-semibold tracking-tight">Prompt settings</h1>
        <p className="text-sm text-muted-foreground">
          These knobs shape every chat. Templates support <code>{"{{char}}"}</code> and{" "}
          <code>{"{{user}}"}</code>.
        </p>
      </header>
      <SettingsForm initial={settings} />
    </main>
  );
}
