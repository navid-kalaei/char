import { AuthShell } from "@/components/auth/auth-ui";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { readAdminSettings } from "@/lib/settings/settings";
import { SocialIconLink } from "@/components/social-links";
import { ExitActions } from "./exit-actions";

export const dynamic = "force-dynamic";

// Build-time inlined (static property access only) — the support line is
// Discord-backed and vanishes when no invite is configured.
const HAS_DISCORD = Boolean(process.env.NEXT_PUBLIC_DISCORD_INVITE_URL);

/**
 * The 18+-only exit page. Accounts with a stored under-18 birthdate are
 * redirected here from every gate (layouts, /start, requireUserId) and their
 * API calls 403 — see current-user.ts. Lives outside the gated route groups
 * and is proxy-public, so the redirects can't loop. Deliberately shows NO user
 * data and is exempt from the consent modal (ConsentGate EXEMPT_PATHS).
 */
export default async function EighteenPlusPage() {
  const settings = await readAdminSettings();

  return (
    <AuthShell>
      <Card>
        <CardHeader>
          <CardTitle className="text-2xl">Char is for adults only</CardTitle>
          <CardDescription>
            Char is an 18+ platform, and our records indicate you don&apos;t meet that
            requirement yet.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-3 text-sm text-muted-foreground">
            <p>
              We can&apos;t offer you access — this isn&apos;t personal, and your account
              data hasn&apos;t been shared or changed.
            </p>
            {HAS_DISCORD && (
              <p>
                If you believe this is a mistake,{" "}
                <SocialIconLink
                  platform="discord"
                  location="footer"
                  label="Contact us on Discord"
                  className="font-medium text-foreground underline underline-offset-4"
                >
                  contact us on Discord
                </SocialIconLink>
                .
              </p>
            )}
            <p>
              If you&apos;re going through a hard time, please talk to someone:{" "}
              <a
                href={settings.helplineUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-foreground underline underline-offset-4"
              >
                {settings.helplineText}
              </a>
              .
            </p>
          </div>
          <ExitActions safeExitUrl={settings.safeExitUrl} />
        </CardContent>
      </Card>
    </AuthShell>
  );
}
