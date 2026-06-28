import { safeNextPath } from "@/lib/auth/safe-redirect";
import { AuthShell } from "@/components/auth/auth-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { TwoFactorChallenge } from "./two-factor-challenge";

export const dynamic = "force-dynamic";

/**
 * Second-factor challenge. Reached after the password (or Discord) step when the
 * account has 2FA enabled: Better Auth withholds the real session and the client
 * plugin's onTwoFactorRedirect sends the user here (see lib/auth/client.ts).
 *
 * Deliberately NOT session-gated — at this point there is only a short-lived
 * two-factor cookie, not a full session, so requireUserId would bounce a
 * mid-sign-in user back to /login. Lives outside the (app) group so the app
 * layout's gates don't intercept it.
 */
export default async function TwoFactorPage(props: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const searchParams = await props.searchParams;
  const next = safeNextPath(searchParams.next);

  return (
    <AuthShell>
      <Card>
        <CardHeader>
          <CardTitle className="text-2xl">Two-factor verification</CardTitle>
          <CardDescription>
            Enter the code from your authenticator app to finish signing in.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <TwoFactorChallenge next={next} />
        </CardContent>
      </Card>
    </AuthShell>
  );
}
