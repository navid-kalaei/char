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
        <WalletChip />
      </div>

      {/* Each screen owns its own card: Creator v2's Spark/Suggestions panels are
          a narrow 760px column (design §01/§02), while the full editor stays the
          wide two-column form it has always been. */}
      <CharacterCreator />
    </main>
  );
}
