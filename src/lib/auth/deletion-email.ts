import { DELETED_ACCOUNT_RETENTION_DAYS } from "@/lib/auth/account-erasure";
import { greetableFrom } from "@/lib/auth/auth-emails";
import { getBalance } from "@/lib/billing/wallet";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { sendEmailBestEffort } from "@/lib/email/send";
import { deletionReceiptEmail } from "@/lib/email/templates";

/**
 * The deletion receipt, sent from Better Auth's `afterDelete` hook beside
 * `retireDeletedUser`. By then the auth rows are gone, so everything the mail
 * needs comes from the `user` object the hook still holds — plus the wallet,
 * which survives deletion by design (a financial record), so the remaining
 * balance is a normal read by the old id. Best-effort: a failed balance read
 * means "no money line", a failed send is logged — neither can touch the
 * deletion, which has already happened.
 */
export async function sendDeletionReceipt(user: {
  id: string;
  email: string;
  name: string;
}): Promise<void> {
  const balanceUsd = await getBalance(user.id)
    .then((b) => b.availableMicro / MICRO_PER_USD)
    .catch(() => 0);
  await sendEmailBestEffort(
    deletionReceiptEmail(user.email, greetableFrom(user), {
      retentionDays: DELETED_ACCOUNT_RETENTION_DAYS,
      balanceUsd,
    }),
    "deletion-receipt"
  );
}
