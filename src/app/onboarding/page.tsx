import { redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession, needsTwoFactorEnrollment } from "@/lib/auth/current-user";
import { loginPath } from "@/lib/auth/gate-redirects";
import { onboardingStepNext } from "@/lib/auth/onboarding-next";
import { isMinor } from "@/lib/auth/demographics";
import { safeNextPath } from "@/lib/auth/safe-redirect";
import { AuthShell, MutedLink } from "@/components/auth/auth-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { OnboardingForm } from "./onboarding-form";
import { HandleForm } from "./handle-form";

export const dynamic = "force-dynamic";

/**
 * One-time onboarding gate — now TWO steps, both driven from the server so the
 * browser can't skip one: demographics (birthdate + gender), then the permanent
 * community `@handle`. Reached after login (every gate mount redirects here while
 * `needsOnboarding()` is true), so it catches BOTH email and Discord users —
 * Discord carries neither a birthday, a gender, nor a handle. Lives outside the
 * (app) route group on purpose, so the layout gate that points here can't loop
 * back on itself.
 *
 * Step order matters: demographics first, because a stored minor must be locked
 * out (below) before we hand them a public identity.
 */
export default async function OnboardingPage(
  props: {
    searchParams: Promise<{ next?: string | string[] }>;
  }
) {
  const searchParams = await props.searchParams;
  const session = await getSession();
  if (!session?.user) redirect(await loginPath());

  const next = safeNextPath(searchParams.next);
  const user = session.user;
  // A stored-minor account is locked out platform-wide — including this form
  // (its API would reject any change; the birthdate is immutable anyway).
  if (isMinor(user)) redirect(AGE_RESTRICTED_PATH);

  const needsDemographics = !user.birthdate || !user.gender;
  const needsHandle = !user.handle;
  // Everything collected → nothing to do here.
  if (!needsDemographics && !needsHandle) redirect(next);

  // Admins are required to have 2FA. Send them straight to enrollment after
  // onboarding rather than dropping them into the app where admin actions would
  // dead-end (the action would 403 and bounce them here anyway).
  // The final step's `next` also carries `?welcome=1` (never for an admin
  // headed to enrollment) — see onboardingStepNext.
  const adminNeedsEnroll = needsTwoFactorEnrollment(user);

  if (needsHandle && !needsDemographics) {
    return (
      <AuthShell>
        <Card>
          <CardHeader>
            {/* §01 Context B's eyebrow — true of BOTH contexts: a handle is
                claimed exactly once, ever.
                DESIGN-DEVIATION: no "3 / 3" step dots (§01 Context A). Both
                contexts render through THIS page and onboarding's two steps are
                each conditional, so at the handle step the total is unknowable —
                a progress indicator whose denominator changes between two loads
                is worse than none. */}
            <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-primary">
              One-time setup
            </p>
            <CardTitle className="text-2xl">Choose your handle</CardTitle>
            <CardDescription>
              Your permanent identity on Char — it becomes your profile URL and how
              you’re credited everywhere.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <HandleForm
              next={onboardingStepNext({ step: "handle", next, needsHandle, adminNeedsEnroll })}
              currentName={user.name}
            />
          </CardContent>
        </Card>
      </AuthShell>
    );
  }

  // Demographics step. While a handle is still owed it comes BACK here rather
  // than going to `next` (onboardingStepNext explains why).
  const afterDemographics = onboardingStepNext({ step: "demographics", next, needsHandle, adminNeedsEnroll });

  return (
    <AuthShell>
      <Card>
        <CardHeader>
          <CardTitle className="text-2xl">Confirm your date of birth</CardTitle>
          <CardDescription>
            Char is available to adults 18 and older. Your date of birth is used only to
            verify this — we don’t show it to anyone.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <OnboardingForm next={afterDemographics} />
          <p className="mt-5 border-t pt-4 text-xs text-muted-foreground">
            {adminNeedsEnroll ? (
              // Admin accounts MUST enroll — tell them what happens next.
              <>Next: set up two-factor authentication. It’s required for admin accounts.</>
            ) : (
              // Normal users: a nudge, not a requirement.
              <>
                Tip: once you’re in, secure your account with two-factor
                authentication in{" "}
                <MutedLink href="/settings/account">Settings → Account</MutedLink>
                .
              </>
            )}
          </p>
        </CardContent>
      </Card>
    </AuthShell>
  );
}
