import { headers } from "next/headers";
import { auth } from "@/lib/auth/auth";
import { db } from "@/db/index";
import { user } from "@/db/schema/auth";
import { requireAdmin } from "@/lib/auth/current-user";
import { userRefFor } from "@/lib/auth/user-refs";
import { firstValue } from "@/lib/url-params";
import { AdminBilling } from "./admin-billing";
import { PaymentRails } from "./payment-rails";
import { PlatformOverview } from "./platform-overview";
import { RiskReview } from "./risk-review";

export const dynamic = "force-dynamic";

/**
 * The user-picker option every admin panel takes. Built here once and fanned out
 * to PlatformOverview / RiskReview / AdminBilling / UsageTable — one declaration,
 * so a panel can't silently narrow it and drop a field it should be showing.
 */
export interface AdminUserOption {
  /** `user.short_id` — the ADMIN-surface ref (§10 A2), not the Better Auth uuid. */
  id: string;
  email: string;
  name: string | null;
  banned: boolean;
}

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
  const linkedUserId = firstValue((await props.searchParams).user) ?? null;
  const result = await auth.api.listUsers({
    query: { limit: 500, sortBy: "createdAt", sortDirection: "desc" },
    headers: await headers(),
  });
  // Better Auth owns identity (role/ban), but not our `short_id` — so the ref
  // every admin surface speaks (§10 A2) is mapped in from our own table. A row
  // with no ref can't be addressed by any admin URL, so it is dropped rather
  // than rendered with an id that 404s.
  const refById = new Map(
    (await db.select({ id: user.id, ref: user.shortId }).from(user)).map((r) => [r.id, r.ref]),
  );
  const users: AdminUserOption[] = result.users.flatMap((u) => {
    const ref = refById.get(u.id);
    return ref
      ? [{
          id: ref,
          email: u.email ?? ref,
          name: u.name ?? null,
          banned: Boolean((u as { banned?: boolean | null }).banned),
        }]
      : [];
  });
  return (
    <main className="container mx-auto max-w-list py-10">
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">Billing</h1>
        <p className="text-sm text-muted-foreground">
          Inspect a user&apos;s prepaid wallet and grant or correct credit. Every
          adjustment is an immutable ledger entry.
        </p>
      </header>
      <div className="space-y-6">
        <PlatformOverview users={users} />
        <RiskReview users={users} currentAdminId={adminId} />
        <PaymentRails />
        <AdminBilling users={users} linkedUserId={linkedUserId} />
      </div>
    </main>
  );
}
