import { redirect } from "next/navigation";
import { getSession, isActiveAdmin } from "@/lib/auth/current-user";
import {
  readAdminSettings,
  readSettings,
  redactAdminFieldsForUser,
  redactSettingsForClient,
} from "@/lib/settings/settings";
import { SettingsForm } from "./settings-form";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const session = await getSession();
  if (!session?.user) redirect("/login");
  const userId = session.user.id;
  // isActiveAdmin, not a raw role check (auth.md §12 rule 4). Load-bearing here:
  // this value decides whether instance settings are REDACTED, so a raw check
  // would show an un-enrolled admin the admin-only fields.
  const isAdmin = isActiveAdmin(session.user);

  // Effective view: per-user values with the instance-wide admin keys applied.
  // Secrets are always redacted; for non-admins the operator's prompt texts and
  // model/engine choices are blanked too (their form doesn't render them).
  const [user, admin] = await Promise.all([readSettings(userId), readAdminSettings()]);
  const effective = redactSettingsForClient({ ...user, ...admin });
  const settings = isAdmin ? effective : redactAdminFieldsForUser(effective);
  // The NSFW addendum is inert unless the operator authored the text. Pass a
  // boolean (not the redacted-away text) so non-admins only see the toggle when
  // enabling it would actually do something.
  const nsfwConfigured = admin.nsfwPrompt.trim().length > 0;

  return (
    <>
      <p className="mb-6 text-sm text-muted-foreground">
        These knobs shape every chat. Templates support <code>{"{{char}}"}</code> and{" "}
        <code>{"{{user}}"}</code>.
      </p>
      <SettingsForm initial={settings} isAdmin={isAdmin} nsfwConfigured={nsfwConfigured} />
    </>
  );
}
