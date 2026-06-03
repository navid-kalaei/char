import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/current-user";
import { AccountForm } from "./account-form";

export const dynamic = "force-dynamic";

export default async function AccountSettingsPage() {
  const session = await getSession();
  if (!session?.user) redirect("/login");

  return (
    <>
      <p className="mb-6 text-sm text-muted-foreground">
        Signed in as <span className="font-medium text-foreground">{session.user.email}</span>
      </p>
      <AccountForm email={session.user.email ?? ""} />
    </>
  );
}
