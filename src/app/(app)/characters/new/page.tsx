import Link from "next/link";
import { CharacterCreator } from "./character-creator";
import { WalletChip } from "@/components/wallet-chip";

export const dynamic = "force-dynamic";

// Auth, the 18+ lockout and the onboarding gate are all inherited from the (app)
// route group's layout — this page adds no route group, so it introduces no new
// gating decision. See docs/architecture/auth.md §13.
export default function NewCharacterPage() {
  return (
    <main className="container mx-auto max-w-form py-6 sm:py-10">
      <div className="mb-3 flex items-center gap-3 px-1">
        <Link
          href="/library"
          className="text-xs font-medium text-muted-foreground transition hover:text-foreground"
        >
          ← My characters
        </Link>
        <WalletChip />
      </div>

      <div className="rounded-2xl border bg-card p-5 shadow-lg sm:p-8">
        <header className="mb-6 space-y-1">
          <h1 className="text-3xl font-semibold tracking-tight">New character</h1>
          <p className="text-sm text-muted-foreground">
            Describe what you want and let AI draft it, or fill in the form yourself.
            Only a name is required.
          </p>
        </header>
        <CharacterCreator />
      </div>
    </main>
  );
}
