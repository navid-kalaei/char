import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { getCharacter } from "@/lib/characters/characters";
import { getPublicImageCatalog } from "@/lib/images/image-catalog";
import { publicCharacterForLineage } from "@/lib/community/published-images";
import { characterUrl } from "@/lib/community/urls";
import { Button } from "@/components/ui/button";
import { CharacterImageStudio } from "./character-image-studio";

export const dynamic = "force-dynamic";

/**
 * The character-rooted image studio (community slice 2c — Prompt 8 §01).
 *
 * Inside the `(app)` route group, so it inherits that layout's gates (auth, the
 * 18+ lockout, onboarding) — the route-group trap in CLAUDE.md is exactly the
 * mistake a new top-level route makes. `requireUserId()` is still called here
 * because ownership of THIS character is a page-level fact, not a layout one.
 *
 * The roster is resolved server-side (no client waterfall before the first
 * paint), through the public projection — provider, checkpoint and render params
 * never enter the RSC payload.
 */
export default async function CharacterImageStudioPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ prompt?: string; model?: string }>;
}) {
  const [{ id }, sp] = await Promise.all([props.params, props.searchParams]);
  const lineageId = decodeURIComponent(id);
  const userId = await requireUserId();
  const character = await getCharacter(userId, lineageId);
  if (!character) notFound();

  // Slice 5c: the gallery-publish gate, resolved server-side. A character the
  // user holds but hasn't published resolves to null — the Publish button still
  // renders and explains the fix (see ImageStudioProps.publish).
  const [models, publicId] = await Promise.all([
    getPublicImageCatalog(),
    publicCharacterForLineage(userId, lineageId),
  ]);

  return (
    <main className="container mx-auto max-w-form py-10">
      <div className="mb-4">
        <Link href={`/characters/${encodeURIComponent(lineageId)}/edit`}>
          <Button variant="ghost" size="sm">
            ← Back to {character.name}
          </Button>
        </Link>
      </div>
      <header className="mb-6 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">{character.name}</h1>
        <p className="text-muted-foreground">Generating images of this character.</p>
      </header>

      <CharacterImageStudio
        lineageId={lineageId}
        name={character.name}
        description={character.description}
        personality={character.personality ?? ""}
        tags={character.tags.join(", ")}
        // "Reuse this prompt" hands the studio a prompt + model to start from, so
        // it skips the auto-derivation (and its charge) entirely.
        initialPrompt={sp?.prompt}
        initialModelId={sp?.model}
        models={models}
        publish={{
          characterPublic: publicId !== null,
          ...(publicId ? { characterUrl: characterUrl(publicId, character.name) } : {}),
        }}
      />
    </main>
  );
}
