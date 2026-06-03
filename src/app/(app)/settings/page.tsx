import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/current-user";
import {
  readAdminSettings,
  readSettings,
  redactAdminFieldsForUser,
  redactSettingsForClient,
} from "@/lib/settings";
import { SettingsForm } from "./settings-form";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const session = await getSession();
  if (!session?.user) redirect("/login");
  const userId = session.user.id;
  const isAdmin = (session.user as { role?: string }).role === "admin";

  // Effective view: per-user values with the instance-wide admin keys applied.
  // Secrets are always redacted; for non-admins the operator's prompt texts and
  // model/engine choices are blanked too (their form doesn't render them).
  const [user, admin] = await Promise.all([readSettings(userId), readAdminSettings()]);
  const effective = redactSettingsForClient({ ...user, ...admin });
  const settings = isAdmin ? effective : redactAdminFieldsForUser(effective);

  return (
    <>
      <p className="mb-6 text-sm text-muted-foreground">
        These knobs shape every chat. Templates support <code>{"{{char}}"}</code> and{" "}
        <code>{"{{user}}"}</code>.
      </p>
      <SettingsForm initial={settings} isAdmin={isAdmin} />
    </>
  );
}
