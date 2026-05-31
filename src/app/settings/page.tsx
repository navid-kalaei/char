import Link from "next/link";
import { readSettings } from "@/lib/settings";
import { Button } from "@/components/ui/button";
import { SettingsForm } from "./settings-form";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const settings = await readSettings();
  return (
    <main className="container mx-auto max-w-3xl py-10">
      <div className="mb-6">
        <Link href="/">
          <Button variant="ghost" size="sm">
            ← All characters
          </Button>
        </Link>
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
