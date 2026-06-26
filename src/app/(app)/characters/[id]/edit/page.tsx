import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { getCharacter, characterToCardInput } from "@/lib/characters";
import { Button } from "@/components/ui/button";
import { EditCharacterForm } from "../../character-form";

export const dynamic = "force-dynamic";

/**
 * Edit one of the user's own characters. [id] is the lineageId. Editing a public
 * character isn't reachable here — that goes through clone-to-edit first (which
 * lands on this page for the new private copy with ?copied=1).
 */
export default async function EditCharacterPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ copied?: string }>;
}) {
  const [{ id }, sp] = await Promise.all([props.params, props.searchParams]);
  const lineageId = decodeURIComponent(id);
  const userId = await requireUserId();
  const character = await getCharacter(userId, lineageId);
  if (!character) notFound();

  const isCopy = sp?.copied === "1";

  return (
    <main className="container mx-auto max-w-3xl py-10">
      <div className="mb-6">
        <Link href="/library">
          <Button variant="ghost" size="sm">
            ← My characters
          </Button>
        </Link>
      </div>
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">
          {isCopy ? "Edit your copy" : `Edit ${character.name}`}
        </h1>
        <p className="text-muted-foreground">
          Saving stores a new version. Your existing chats keep the version they started with.
        </p>
      </header>
      <EditCharacterForm
        lineageId={lineageId}
        initial={characterToCardInput(character)}
        initialTagsText={character.tags.join(", ")}
        initialAvatarUrl={character.avatarPath}
        baseCardId={character.cardId}
        isCopy={isCopy}
      />
    </main>
  );
}
