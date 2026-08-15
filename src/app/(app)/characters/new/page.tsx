import { redirect } from "next/navigation";
import { CharacterCreator } from "./character-creator";
import { WalletChip } from "@/components/wallet-chip";
import { getSession } from "@/lib/auth/current-user";
import { listPersonas } from "@/lib/personas/personas";

export const dynamic = "force-dynamic";

// Auth, the 18+ lockout and the onboarding gate are all inherited from the (app)
// route group's layout — this page adds no route group, so it introduces no new
// gating decision. See docs/architecture/auth.md §13.
export default async function NewCharacterPage() {
  // Who is looking — resolved HERE, on the server, the way every other mount of
  // the publish flow does it. §05's Ready card needs two facts about them: the
  // identity a publish is attributed to, and the ACTIVE PERSONA's name, because
  // the first message is shown in real chat treatment and the chat room
  // substitutes {{user}} with exactly that (chat-room.tsx).
  const session = await getSession();
  if (!session?.user) redirect("/login");
  const personas = await listPersonas(session.user.id);
  const viewer = {
    name: session.user.name || "You",
    handle: session.user.handle ?? null,
    personaName: personas.personas.find((p) => p.id === personas.activeId)?.name ?? "User",
  };
  return (
    <main className="container mx-auto max-w-form py-6 sm:py-10">
      <div className="mb-3 flex items-center gap-3 px-1">
        <WalletChip />
      </div>

      {/* Each screen owns its own card: Creator v2's Spark/Suggestions panels are
          a narrow 760px column (design §01/§02), while the full editor stays the
          wide two-column form it has always been. */}
      <CharacterCreator viewer={viewer} />
    </main>
  );
}
