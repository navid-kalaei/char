import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { BILLING_PATH } from "@/lib/app-urls";
import { PaymentsTable } from "./payments-table";

export const dynamic = "force-dynamic";

// Money-in record: top-ups, promo credits, refunds/chargebacks — everything
// that isn't a spend debit (those live under /settings/billing/usage). Gated
// by the (app) group; requireUserId per the page rule.
export default async function PaymentsHistoryPage() {
  await requireUserId();
  return (
    <section className="space-y-4">
      <header className="space-y-1">
        <h2 className="text-lg font-semibold">Payments</h2>
        <p className="text-sm text-muted-foreground">
          Every top-up, promo credit, and refund on your account.{" "}
          <Link href={BILLING_PATH} className="text-primary hover:underline">
            Back to billing
          </Link>
        </p>
      </header>
      <PaymentsTable />
    </section>
  );
}
