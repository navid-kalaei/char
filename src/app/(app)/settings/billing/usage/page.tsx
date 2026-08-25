import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { BILLING_PATH } from "@/lib/app-urls";
import { firstValue, type RawSearchParams } from "@/lib/url-params";
import { SPEND_WINDOW_DAYS, type SpendWindow } from "../billing-ui";
import { UsageHistory } from "./usage-history";

export const dynamic = "force-dynamic";

// Money-out record: what the wallet was charged, by day and category, with
// per-charge drill-down. §11.12: the window filter lives in the URL, server-
// parsed for the initial render.
export default async function SpendHistoryPage(props: {
  searchParams: Promise<RawSearchParams>;
}) {
  await requireUserId();
  const raw = Number(firstValue((await props.searchParams).days) ?? NaN);
  const initialDays: SpendWindow = (SPEND_WINDOW_DAYS as readonly number[]).includes(raw)
    ? (raw as SpendWindow)
    : 30;
  return (
    <section className="space-y-4">
      <header className="space-y-1">
        <h2 className="text-lg font-semibold">Spending</h2>
        <p className="text-sm text-muted-foreground">
          Every charge to your balance, by day. Expand a day for the individual
          charges.{" "}
          <Link href={BILLING_PATH} className="text-primary hover:underline">
            Back to billing
          </Link>
        </p>
      </header>
      <UsageHistory initialDays={initialDays} />
    </section>
  );
}
