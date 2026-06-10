import Link from "next/link";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/auth/current-user";
import { ImportPanel } from "./import-panel";

export default async function ImportPage() {
  // Importing is admin-only. Non-admins are redirected away — gated here so a
  // direct URL can't reach the panel even though the nav button is hidden.
  await requireAdmin();
  return (
    <main className="container mx-auto max-w-3xl py-10">
      <div className="mb-6">
        <Link href="/library">
          <Button variant="ghost" size="sm">
            ← My characters
          </Button>
        </Link>
      </div>
      <header className="mb-8 space-y-1 border-b pb-6">
        <h1 className="text-3xl font-semibold tracking-tight">Import a character</h1>
        <p className="text-sm text-muted-foreground">
          Upload a character card file, or import one by URL from chub.ai, characterhub,
          janitorai, pygmalion.chat, AICharacterCards, RisuAI, or Perchance.
        </p>
      </header>
      <ImportPanel />
    </main>
  );
}
