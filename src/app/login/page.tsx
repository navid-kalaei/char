import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { DiscordStartAttribution } from "@/components/discord-showcase";
import { getUserId } from "@/lib/auth/current-user";
import { authIntro } from "@/lib/auth/auth-intro";
import { safeNextPath } from "@/lib/auth/safe-redirect";
import { socialErrorCode } from "@/lib/auth/auth-errors";

export const dynamic = "force-dynamic";

export default async function LoginPage(
  props: {
    searchParams: Promise<{
      next?: string | string[];
      social?: string | string[];
      error?: string | string[];
    }>;
  }
) {
  const searchParams = await props.searchParams;
  const next = safeNextPath(searchParams.next);
  if (await getUserId()) redirect(next);
  return (
    <AuthForm
      mode="login"
      next={next}
      intro={authIntro("login", next)}
      socialError={socialErrorCode(searchParams)}
      // /start/[id] is redirect-only, so share-link visitors land here — give
      // the community artifact they followed its attribution (spec §2.3).
      footer={next.startsWith("/start/") ? <DiscordStartAttribution /> : undefined}
    />
  );
}
