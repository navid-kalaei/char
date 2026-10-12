import { Page, PageTitle } from "@/components/page";
import { requireAdmin } from "@/lib/auth/current-user";
import { adminUserOptionByRef, userRefFor } from "@/lib/auth/user-refs";
import { firstValue } from "@/lib/url-params";
import { AdminBilling } from "./admin-billing";
import { PaymentRails } from "./payment-rails";
import { PlatformOverview } from "./platform-overview";
import { RiskReview } from "./risk-review";

export const dynamic = "force-dynamic";

// Admin billing: look up any user's wallet balance + ledger and comp/correct
// credit. The /admin subtree is guarded by requireAdmin in admin/layout.tsx;
// re-checked here for defence in depth.
export default async function AdminBillingPage(props: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  // The self-check below compares against ids the CLIENT holds, which are
  // `user.short_id` since §10 A2 — `requireAdmin` returns the uuid, so a raw
  // comparison would silently never match and quietly drop the "you" guard.
  const adminId = (await userRefFor(await requireAdmin())) ?? "";
  // §11.10: `?user=` is a bookmarkable deep link (the payment-anomaly Discord
  // alerts point here), not a one-shot handoff — so it is SERVER-read and
  // arrives as a prop, rather than being fished out of the URL after hydration.
  // Only THAT account is loaded (one lookup on the short_id index) so its label
  // renders on first paint; every other account is found by the picker's
  // server search. The panels label their own rows from their own payloads.
  const linkedRef = firstValue((await props.searchParams).user);
  const linkedUser = linkedRef ? await adminUserOptionByRef(linkedRef) : null;
  return (
    <Page>
      <header className="mb-8 space-y-1">
        <PageTitle>Billing</PageTitle>
        <p className="text-sm text-muted-foreground">
          Inspect a user’s prepaid wallet and grant or correct credit. Every
          adjustment is an immutable ledger entry.
        </p>
      </header>
      <div className="space-y-6">
        <PlatformOverview />
        <RiskReview currentAdminId={adminId} />
        <PaymentRails />
        <AdminBilling linkedUser={linkedUser} />
      </div>
    </Page>
  );
}
