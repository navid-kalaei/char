"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useSession } from "@/lib/auth/client";
import { safeNextPath } from "@/lib/auth/safe-redirect";
import { EnrollCard, EnrolledCard } from "./two-factor-cards";

/**
 * Two-factor authentication in account settings — a thin orchestrator that
 * switches between the enroll and manage cards. It owns only two facts:
 *   • whether 2FA is on (from the session), and
 *   • the backup codes from a just-completed enroll, so they survive the swap to
 *     the manage card before the session's twoFactorEnabled has refreshed.
 * All form state lives inside the cards (see two-factor-cards.tsx).
 *
 * Optional opt-in for everyone; REQUIRED for admins — the server bounces an
 * un-enrolled admin here with ?enroll=2fa (requireAdmin in current-user.ts),
 * which sets `promptEnroll`. `hasPassword` is derived server-side and passed in,
 * so there's no client round-trip to learn whether to ask for a password.
 */
export function TwoFactorSection({
  hasPassword,
  promptEnroll = false,
}: {
  hasPassword: boolean;
  promptEnroll?: boolean;
}) {
  const { data: session } = useSession();
  const enabled = Boolean(
    (session?.user as { twoFactorEnabled?: boolean | null } | undefined)?.twoFactorEnabled,
  );

  // Codes from an enroll completed in this view. Keeps the manage card showing
  // them even before useSession reports the new twoFactorEnabled (no flash), and
  // is cleared on disable so we drop back to the enroll card.
  const [justEnrolledCodes, setJustEnrolledCodes] = React.useState<string[] | null>(null);

  // `?next=` (e.g. from buying Private): offered AFTER enrolment as a link, not
  // an auto-redirect — the backup codes above must be saved first.
  const next = safeNextPath(useSearchParams().get("next") ?? undefined);

  if (enabled || justEnrolledCodes !== null) {
    return (
      <>
        {justEnrolledCodes !== null && next !== "/" ? (
          <p className="mb-3 text-sm">
            <Link href={next} className="font-medium text-primary underline-offset-2 hover:underline">
              Continue where you were
            </Link>
          </p>
        ) : null}
        <EnrolledCard
          hasPassword={hasPassword}
          freshCodes={justEnrolledCodes ?? undefined}
          onDisabled={() => setJustEnrolledCodes(null)}
        />
      </>
    );
  }

  return (
    <EnrollCard
      hasPassword={hasPassword}
      promptEnroll={promptEnroll}
      onDone={setJustEnrolledCodes}
    />
  );
}
