import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { characterEditorUrl, studioUrl } from "@/lib/app-urls";
import {
  getCharacterById,
  characterToCardInput,
  listCharacterHistory,
} from "@/lib/characters/characters";
import { characterLoreView } from "@/lib/lorebooks/lorebooks";
import { Button } from "@/components/ui/button";
import { CharacterImageLibrary } from "@/components/images/image-library";
import { cheapestImageMicro } from "@/components/images/price";
import { getPublicImageCatalog } from "@/lib/images/image-catalog";
import { publicCharacterForLineage } from "@/lib/community/published-images";
import { avatarIsGenerated } from "@/lib/community/published-characters";
import { remixSourceForLineage } from "@/lib/community/remix";
import { characterUrl } from "@/lib/community/urls";
import { EditCharacterForm } from "../character-form";

export const dynamic = "force-dynamic";

/**
 * Edit one of the user's own characters — `/characters/[id]`, the BARE member
 * URL (UI URL scheme §11.5: no verbs in paths; the member URL *is* the editor on
 * private surfaces, as `/personas/<id>` and `/lorebooks/<id>` already were). It
 * lived at `/characters/[id]/edit` until the URL redesign.
 *
 * `[id]` is the lineage's humane short id. Editing a public character isn't
 * reachable here — that goes through clone-to-edit first, which lands on this
 * page for the new private copy (its arrival banner rides a one-shot
 * sessionStorage handoff now, not `?copied=1` — §11.10, lib/copied-to-edit).
 */
export default async function EditCharacterPage(props: {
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
  // the inference path both use. Derive the lore view + current version number on
  // the server (not a client effect).
  const [loreView, history, landing, imageModels, avatarGenerated] = await Promise.all([
    characterLoreView(userId, character.id),
    listCharacterHistory(userId, lineageId),
    // Slice 5c: the strip's Publish action needs to know whether this character
    // has a public page to publish an image ONTO.
    publicCharacterForLineage(userId, lineageId),
    // §03's empty state names the price floor; it comes off the live roster so a
    // roster edit can't leave stale money in the copy.
    getPublicImageCatalog(),
    // §10.2 for the portrait controls: the same predicate the publish route
    // refuses on, so the editor's "uploaded" note and the gate never disagree.
    remixSourceForLineage(userId, lineageId).then((source) =>
      avatarIsGenerated(userId, character.avatarHash ?? null, source),
    ),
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
          {`Edit ${character.name}`}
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
        initialAvatarFocalY={character.avatarFocalY ?? null}
        // Uploads are locked on the creator's OWN live publication (the save
        // route refuses them too); a holder's clone is still private-only.
        portrait={{ uploadLocked: landing?.own === true, generated: avatarGenerated }}
        baseCardId={character.cardId}
        currentVersion={currentVersion}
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
