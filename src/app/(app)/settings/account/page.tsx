import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth/auth";
import { getSession } from "@/lib/auth/current-user";
import { loginPath } from "@/lib/auth/gate-redirects";
import { getRefundableSplit } from "@/lib/billing/refund-on-delete";
import { AccountForm } from "./account-form";

export const dynamic = "force-dynamic";

export default async function AccountSettingsPage(props: {
  searchParams: Promise<{ enroll?: string | string[] }>;
}) {
  const session = await getSession();
  if (!session?.user) redirect(await loginPath());

  const { enroll } = await props.searchParams;
  // Admins bounced here by requireAdmin arrive with ?enroll=2fa — surface a
  // prominent prompt and let the 2FA section explain why it's required.
  const promptEnroll =
    (Array.isArray(enroll) ? enroll[0] : enroll) === "2fa";

  // Whether this account has a password (email/password) vs. being Discord-only.
  // Derived server-side so the 2FA card knows up front whether to ask for a
  // password — no client round-trip / loading flicker. Best-effort: a failure
  // falls back to "ask for a password" (the safe default).
  let hasPassword = true;
  try {
    const accounts = await auth.api.listUserAccounts({ headers: await headers() });
    hasPassword = accounts.some((a) => a.providerId === "credential");
  } catch {
    /* keep the safe default */
  }

  // What the delete dialog tells the user about their money BEFORE they
  // confirm (billing-open-gaps §B4). null = couldn't read — the dialog says so
  // and stays submittable (hygiene rule 13); the hook re-reads at deletion.
  const refund = await getRefundableSplit(session.user.id).catch(() => null);

  return (
    <>
      <p className="mb-6 text-sm text-muted-foreground">
        Signed in as <span className="font-medium text-foreground">{session.user.email}</span>
      </p>
      <AccountForm
        email={session.user.email ?? ""}
        hasPassword={hasPassword}
        promptEnroll2fa={promptEnroll}
        refund={refund}
      />
    </>
  );
}
