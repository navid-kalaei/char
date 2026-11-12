import { Page, PageTitle } from "@/components/page";
import Link from "next/link";
import { notFound } from "next/navigation";
import { accountDisplayName, requireUserId } from "@/lib/auth/current-user";
import { listPersonas } from "@/lib/personas/personas";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { applyTemplating } from "@/lib/prompts/templating";
import { originIdeaForLineage } from "@/lib/characters/creator-store";
import { OriginIdeaBlock } from "@/components/creator/origin-idea";
import { privateChatsEnabled } from "@/lib/chat/private-chat";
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
  // The lorebook junction keys on the lineage uuid (`character.id` is the humane
  // ref). Derive the lore view + current version number on
  // the server (not a client effect).
  const [loreView, history, landing, imageModels, avatarGenerated, origin, personas, accountName] = await Promise.all([
    characterLoreView(userId, lineageId),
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
    // The idea this character was built under (null for blank/import/clone).
    originIdeaForLineage(userId, lineageId),
    // {{user}} for the origin sentence — resolved on the server like every
    // other display of it (persona → account name), never defaulted.
    listPersonas(userId),
    accountDisplayName(userId),
  ]);
  const userName = resolveUserName(
    personas.personas.find((p) => p.id === personas.activeId)?.name,
    accountName,
  );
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
    <Page width="form">
      <header className="mb-6 space-y-1">
        <PageTitle>
          {`Edit ${character.name}`}
        </PageTitle>
        <p className="text-muted-foreground">
          Saving stores a new version. Your existing chats keep the version they started with.
        </p>
        {origin ? (
          <div className="pt-3">
            <h2 className="text-[10px] font-semibold uppercase tracking-[0.09em] text-muted-foreground">
              Original idea
            </h2>
            <OriginIdeaBlock
              origin={{ ideaRef: origin.ideaRef, text: applyTemplating(origin.text, character.name, userName) }}
              className="mt-1"
            />
          </div>
        ) : null}
      </header>
      <EditCharacterForm
        lineageId={lineageId}
        lineageRef={resolved.shortId}
        privateChatsEnabled={privateChatsEnabled()}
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
    </Page>
  );
}
