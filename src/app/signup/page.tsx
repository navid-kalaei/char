import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { DiscordStartAttribution } from "@/components/discord-showcase";
import { getUserId } from "@/lib/auth/current-user";
import { authIntro } from "@/lib/auth/auth-intro";
import { safeNextPath } from "@/lib/auth/safe-redirect";

export const dynamic = "force-dynamic";

export default async function SignupPage(
  props: {
    searchParams: Promise<{ next?: string | string[]; error?: string | string[] }>;
  }
) {
  const searchParams = await props.searchParams;
  const next = safeNextPath(searchParams.next);
  if (await getUserId()) redirect(next);
  return (
    <AuthForm
      mode="signup"
      next={next}
      intro={authIntro("signup", next)}
      socialError={searchParams.error === "discord"}
      footer={next.startsWith("/start/") ? <DiscordStartAttribution /> : undefined}
    />
  );
}
