import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/current-user";
import { Button } from "@/components/ui/button";
import { AccountForm } from "./account-form";

export const dynamic = "force-dynamic";

export default async function AccountSettingsPage() {
  const session = await getSession();
  if (!session?.user) redirect("/login");

  return (
    <main className="container mx-auto max-w-3xl py-10">
      <div className="mb-6 flex items-center justify-between">
        <Link href="/settings">
          <Button variant="ghost" size="sm">
            ← Prompt settings
          </Button>
        </Link>
      </div>
      <header className="mb-8 space-y-1 border-b pb-6">
        <h1 className="text-3xl font-semibold tracking-tight">Account</h1>
        <p className="text-sm text-muted-foreground">
          Signed in as <span className="font-medium text-foreground">{session.user.email}</span>
        </p>
      </header>
      <AccountForm email={session.user.email ?? ""} />
    </main>
  );
}
