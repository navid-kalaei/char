import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { getUserId } from "@/lib/auth/current-user";

export const dynamic = "force-dynamic";

export default async function SignupPage() {
  if (await getUserId()) redirect("/");
  return <AuthForm mode="signup" />;
}
