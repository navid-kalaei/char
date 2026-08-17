import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { characterEditorUrl, studioUrl } from "@/lib/app-urls";
import {
  getCharacter,
  characterToCardInput,
  listCharacterHistory,
} from "@/lib/characters/characters";
import { characterLoreView } from "@/lib/lorebooks/lorebooks";
import { Button } from "@/components/ui/button";
import { CharacterImageLibrary } from "@/components/images/image-library";
import { cheapestImageMicro } from "@/components/images/price";
import { getPublicImageCatalog } from "@/lib/images/image-catalog";
import { publicCharacterForLineage } from "@/lib/community/published-images";
import { characterUrl } from "@/lib/community/urls";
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
  const ref = decodeURIComponent(id);
  const userId = await requireUserId();
  const isCopy = sp?.copied === "1";
  // [id] is the lineage's humane short id — the ONLY form this page resolves.
  const resolved = await resolveLineageRef(userId, ref);
  if (!resolved) notFound();
  const lineageId = resolved.id;
  const character = await getCharacter(userId, lineageId);
  if (!character) notFound();
  // getCharacter sets `id` to the lineageId — the key the lorebook junction and
  // the inference path both use. Derive the lore view + current version number on
  // the server (not a client effect).
  const [loreView, history, landing, imageModels] = await Promise.all([
    characterLoreView(userId, character.id),
    listCharacterHistory(userId, lineageId),
    // Slice 5c: the strip's Publish action needs to know whether this character
    // has a public page to publish an image ONTO.
    publicCharacterForLineage(userId, lineageId),
    // §03's empty state names the price floor; it comes off the live roster so a
    // roster edit can't leave stale money in the copy.
    getPublicImageCatalog(),
  ]);
  const priceFloorMicro = cheapestImageMicro(imageModels);
  const cardInput = characterToCardInput(character);
  const currentVersion = history.find((v) => v.isCurrent)?.version ?? null;

  const attached = loreView.attached.length;
  const global = loreView.globalCount;
  const loreSummary =
    attached === 0
      ? "No books attached yet"
      : `${attached} book${attached === 1 ? "" : "s"} attached`;

  return (
    <main className="container mx-auto max-w-form py-10">
      <header className="mb-6 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">
          {isCopy ? "Edit your copy" : `Edit ${character.name}`}
        </h1>
        <p className="text-muted-foreground">
          Saving stores a new version. Your existing chats keep the version they started with.
        </p>
      </header>
      <EditCharacterForm
        lineageId={lineageId}
        lineageRef={resolved.shortId}
        initial={cardInput}
        initialAvatarUrl={character.avatarPath}
        baseCardId={character.cardId}
        currentVersion={currentVersion}
        isCopy={isCopy}
        // Data, not JSX — the form renders the lore + library rows itself (see
        // EditCharacterForm's prop docs for why the subtree must not cross the
        // RSC boundary as an element).
        lore={{
          summary: loreSummary + (global > 0 ? ` · ${global} global` : ""),
          href: characterEditorUrl(resolved.shortId, "lore"),
        }}
        library={{
          characterName: character.name,
          studioHref: studioUrl(resolved.shortId),
          ...(priceFloorMicro != null ? { priceFloorMicro } : {}),
          publish: {
            characterPublic: landing !== null,
            imagesAllowed: landing?.imagesAllowed ?? false,
            ...(landing ? { characterUrl: characterUrl(landing.publicId, character.name) } : {}),
          },
        }}
      />
    </main>
  );
}
