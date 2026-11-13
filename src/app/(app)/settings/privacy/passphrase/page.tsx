import Link from "next/link";
import { PassphraseSetup } from "@/components/private-chat/passphrase-setup";
import { PRIVACY_SETTINGS_PATH } from "@/lib/app-urls";
import { requireUserId } from "@/lib/auth/current-user";
import { privateChatsEnabled } from "@/lib/chat/private-chat";
import { readUserCrypto } from "@/lib/privacy/user-crypto";
import { firstValue } from "@/lib/url-params";

export const dynamic = "force-dynamic";

export default async function PassphraseSetupPage(props: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const userId = await requireUserId();
  const { next } = await props.searchParams;
  // Already enrolled → say so and point at the Privacy tab. RENDERED, not a
  // redirect: `settings/loading.tsx` wraps this subtree (nested layouts
  // included) in Suspense, so a `redirect()` from here degrades to a 200 with a
  // client-side hop — a status that lies. A failed read falls through to the
  // form: the PUT answers 409 `already_enrolled` if we were wrong, and the form
  // explains it.
  const enrolled = (await readUserCrypto(userId).catch(() => null)) !== null;
  return (
    <section className="space-y-4 rounded-xl border bg-card p-6">
      <h2 className="text-lg font-semibold">Set a passphrase for private chats</h2>
      {enrolled ? (
        <p data-testid="passphrase-already-set" className="text-sm text-muted-foreground">
          You’ve already set a passphrase for private chats. To change it, or to lock this browser,
          go to{" "}
          <Link href={PRIVACY_SETTINGS_PATH} className="text-primary underline-offset-2 hover:underline">
            Settings → Privacy
          </Link>
          .
        </p>
      ) : (
        // `next` is sanitised again (safeNextPath) by the component.
        <PassphraseSetup available={privateChatsEnabled()} next={firstValue(next)} />
      )}
    </section>
  );
}
