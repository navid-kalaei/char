import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { getCharacter, characterToCardInput } from "@/lib/characters/characters";
import { characterLoreView } from "@/lib/lorebooks/lorebooks";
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
  // getCharacter sets `id` to the lineageId — the key the lorebook junction and
  // the inference path both use. Fetch the lore view server-side (derive on the
  // server, not a client effect).
  const loreView = await characterLoreView(userId, character.id);
  const cardInput = characterToCardInput(character);

  return (
    <main className="container mx-auto max-w-form py-10">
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
        initial={cardInput}
        initialTagsText={character.tags.join(", ")}
        initialAvatarUrl={character.avatarPath}
        baseCardId={character.cardId}
        isCopy={isCopy}
      />
      {/* Lore is managed on its own page (reachable from the ⋯ menu too) so the
          edit form stays focused on the versioned card; this is the pointer. */}
      <div className="mt-6 rounded-xl border bg-card p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold">Lore — what this character knows</h2>
            <p className="text-sm text-muted-foreground">
              {loreView.attached.length === 0
                ? "No lore books attached yet."
                : `${loreView.attached.length} book${loreView.attached.length === 1 ? "" : "s"} attached.`}
              {loreView.globalCount > 0
                ? ` ${loreView.globalCount} global book${loreView.globalCount === 1 ? "" : "s"} also apply.`
                : ""}
            </p>
          </div>
          <Link href={`/characters/${encodeURIComponent(lineageId)}/lore`}>
            <Button variant="outline" size="sm">
              Manage lore →
            </Button>
          </Link>
        </div>
      </div>
    </main>
  );
}
