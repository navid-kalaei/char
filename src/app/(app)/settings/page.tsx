import { requireUserId } from "@/lib/auth/current-user";
import { readSettings, redactSettingsForClient } from "@/lib/settings";
import { SettingsForm } from "./settings-form";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const userId = await requireUserId();
  // Redact write-only secrets before they ever reach this client component.
  const settings = redactSettingsForClient(await readSettings(userId));
  return (
    <>
      <p className="mb-6 text-sm text-muted-foreground">
        These knobs shape every chat. Templates support <code>{"{{char}}"}</code> and{" "}
        <code>{"{{user}}"}</code>.
      </p>
      <SettingsForm initial={settings} />
    </>
  );
}
