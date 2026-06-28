import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession, needsTwoFactorEnrollment } from "@/lib/auth/current-user";
import { safeNextPath } from "@/lib/auth/safe-redirect";
import { AuthShell } from "@/components/auth/auth-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { OnboardingForm } from "./onboarding-form";

export const dynamic = "force-dynamic";

/**
 * One-time demographics gate. Reached after login (the (app) layout redirects
 * here whenever birthdate/gender are missing), so it catches BOTH email and
 * Discord users — Discord never carries a birthday or gender, so this is the
 * only place we can learn them. Lives outside the (app) route group on purpose,
 * so the layout gate that points here can't loop back on itself.
 */
export default async function OnboardingPage(
  props: {
    searchParams: Promise<{ next?: string | string[] }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await getSession();
  if (!session?.user) redirect("/login");

  const next = safeNextPath(searchParams.next);
  const user = session.user as {
    birthdate?: string | null;
    gender?: string | null;
    role?: string | null;
    twoFactorEnabled?: boolean | null;
  };
  // Already collected → nothing to do here.
  if (user.birthdate && user.gender) redirect(next);

  // Admins are required to have 2FA. Send them straight to enrollment after
  // onboarding rather than dropping them into the app where admin actions would
  // dead-end (the action would 403 and bounce them here anyway).
  const adminNeedsEnroll = needsTwoFactorEnrollment(user);
  const target = adminNeedsEnroll ? "/settings/account?enroll=2fa" : next;

  return (
    <AuthShell>
      <Card>
        <CardHeader>
          <CardTitle className="text-2xl">A couple of quick details</CardTitle>
          <CardDescription>
            We ask everyone this once. It stays private and helps us keep the platform
            age-appropriate.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <OnboardingForm next={target} />
          <p className="mt-5 border-t pt-4 text-xs text-muted-foreground">
            {adminNeedsEnroll ? (
              // Admin accounts MUST enroll — tell them what happens next.
              <>Next: set up two-factor authentication. It&apos;s required for admin accounts.</>
            ) : (
              // Normal users: a nudge, not a requirement.
              <>
                Tip: once you&apos;re in, secure your account with two-factor
                authentication in{" "}
                <Link
                  href="/settings/account"
                  className="font-medium text-foreground underline-offset-4 hover:underline"
                >
                  Settings → Account
                </Link>
                .
              </>
            )}
          </p>
        </CardContent>
      </Card>
    </AuthShell>
  );
}
