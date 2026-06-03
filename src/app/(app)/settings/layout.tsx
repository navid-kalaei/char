import Link from "next/link";
import { Button } from "@/components/ui/button";
import { SettingsTabs } from "./settings-tabs";

// Shared shell for the settings hub: one header + tab bar, with each tab's
// page (Prompt at /settings, Account at /settings/account) rendered below.
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="container mx-auto max-w-3xl py-10">
      <div className="mb-6 flex items-center justify-between">
        <Link href="/library">
          <Button variant="ghost" size="sm">
            ← My characters
          </Button>
        </Link>
        <Link href="/connection">
          <Button variant="outline" size="sm">
            Connection & model →
          </Button>
        </Link>
      </div>
      <header className="mb-4">
        <h1 className="text-3xl font-semibold tracking-tight">Settings</h1>
      </header>
      <SettingsTabs />
      {children}
    </main>
  );
}
