import Link from "next/link";
import { Button } from "@/components/ui/button";
import { getSession, isActiveAdmin } from "@/lib/auth/current-user";
import { redirect } from "next/navigation";
import { ImportTabs } from "./import-tabs";

export default async function ImportPage() {
  // Importing is open to every signed-in user. PNG/JSON cards are sanitized
  // server-side; the zip/yaml formats are admin-only, so the panel only
  // advertises them to admins. Chat (.jsonl) import is open to everyone — it can only
  // ever write into a character the session user already owns.
  const session = await getSession();
  if (!session?.user) redirect("/login");
  // isActiveAdmin, not a raw role check (auth.md §12 rule 4). Load-bearing here:
  // it unlocks the UNSAFE import formats, which is not a capability to hand to
  // an admin who has not satisfied 2FA.
  const isAdmin = isActiveAdmin(session.user);
  return (
    <main className="container mx-auto max-w-form py-10">
      <div className="mb-6">
        <Link href="/library">
          <Button variant="ghost" size="sm">
            ← My characters
          </Button>
        </Link>
      </div>
      <ImportTabs allowUnsafeFormats={isAdmin} />
    </main>
  );
}
