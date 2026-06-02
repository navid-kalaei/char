import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { getUserId } from "@/lib/auth/current-user";
import { safeNextPath } from "@/lib/auth/safe-redirect";

export const dynamic = "force-dynamic";

export default async function SignupPage({
  searchParams,
}: {
  searchParams: { next?: string | string[] };
}) {
  const next = safeNextPath(searchParams.next);
  if (await getUserId()) redirect(next);
  return <AuthForm mode="signup" next={next} />;
}
