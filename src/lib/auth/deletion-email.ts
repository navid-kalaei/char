import { DELETED_ACCOUNT_RETENTION_DAYS } from "@/lib/auth/account-erasure";
import { greetableFrom } from "@/lib/auth/auth-emails";
import type { RefundSplit } from "@/lib/billing/refund-policy";
import { getBalance } from "@/lib/billing/wallet";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { sendEmailBestEffort } from "@/lib/email/send";
import { deletionReceiptEmail } from "@/lib/email/templates";

/**
 * The deletion receipt, sent from Better Auth's `afterDelete` hook beside
 * `retireDeletedUser`. By then the auth rows are gone, so everything the mail
 * needs comes from the `user` object the hook still holds — plus the wallet,
 * which survives deletion by design (a financial record). The hook hands over
 * the refund split it already read (ONE read serves the tombstone and the
 * receipt); when that read failed the balance is re-read here so the money
 * line can still be right. Best-effort: a failed balance read means "no money
 * line", a failed send is logged — neither can touch the deletion, which has
 * already happened.
 */
export async function sendDeletionReceipt(
  user: {
    id: string;
    email: string;
    name: string;
  },
  opts: { refundRequested?: boolean; refund?: RefundSplit | null } = {}
): Promise<void> {
  const refund = opts.refund ?? null;
  const availableMicro =
    refund?.availableMicro ??
    (await getBalance(user.id)
      .then((b) => b.availableMicro)
      .catch(() => 0));
  await sendEmailBestEffort(
    deletionReceiptEmail(user.email, greetableFrom(user), {
      retentionDays: DELETED_ACCOUNT_RETENTION_DAYS,
      balanceUsd: availableMicro / MICRO_PER_USD,
      refundRequestedUsd:
        opts.refundRequested && refund && refund.refundableMicro > 0
          ? refund.refundableMicro / MICRO_PER_USD
          : 0,
    }),
    "deletion-receipt"
  );
}
