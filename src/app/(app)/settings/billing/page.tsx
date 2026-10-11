import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/current-user";
import { loginPath } from "@/lib/auth/gate-redirects";
import { BillingForm } from "./billing-form";

export const dynamic = "force-dynamic";

export default async function BillingSettingsPage() {
  const session = await getSession();
  if (!session?.user) redirect(await loginPath());

  return (
    <>
      <p className="mb-6 text-sm text-muted-foreground">
        Your prepaid balance funds metered inference. Top up with a card; you're
        charged per token as you chat.
      </p>
      <BillingForm
        email={session.user.email}
        emailVerified={Boolean(session.user.emailVerified)}
      />
    </>
  );
}
