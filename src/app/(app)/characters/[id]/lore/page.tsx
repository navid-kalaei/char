import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { characterEditorUrl } from "@/lib/app-urls";
import { getCharacterById, characterToCardInput } from "@/lib/characters/characters";
import { characterLoreView } from "@/lib/lorebooks/lorebooks";
import { Button } from "@/components/ui/button";
import { CharacterLoreSection } from "../CharacterLoreSection";

export const dynamic = "force-dynamic";

/**
 * Dedicated lore home for a character ([id] = lineageId), reachable from the ⋯
 * menu and a pointer on the edit page. Lore lived only at the bottom of the long
 * edit form before — undiscoverable; this gives it its own destination and keeps
 * the edit form focused on the (versioned) card. Same auth + data path as the
 * edit page: `requireUserId()` gate, owner-scoped `getCharacterById`, and the lore
 * view derived on the server.
 */
export default async function CharacterLorePage(props: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await props.params;
  const ref = decodeURIComponent(id);
  const userId = await requireUserId();
  // [id] is the lineage's humane short id — the ONLY form this page resolves.
  const resolved = await resolveLineageRef(userId, ref);
  if (!resolved) notFound();
  const lineageId = resolved.id;
  const character = await getCharacterById(userId, lineageId);
  if (!character) notFound();

  // getCharacterById sets `id` to the lineageId — the key the lorebook junction and
  // the inference path both use.
  const loreView = await characterLoreView(userId, character.id);
  const cardInput = characterToCardInput(character);

  return (
    <main className="container mx-auto max-w-form py-10">
      <div className="mb-6">
        <Link href={characterEditorUrl(resolved.shortId)}>
          <Button variant="ghost" size="sm">
            ← Back to {character.name}
          </Button>
        </Link>
      </div>
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">Lore</h1>
        <p className="text-muted-foreground">
          {`The lore books ${character.name} knows. Attaching is immediate — it doesn't create a new character version.`}
        </p>
      </header>
      <CharacterLoreSection
        lineageRef={resolved.shortId}
        initial={loreView}
        importedWorld={cardInput.world ?? ""}
      />
    </main>
  );
}
