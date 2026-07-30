import Link from "next/link";
import { notFound } from "next/navigation";
import { WalletChip } from "@/components/wallet-chip";
import { requireUserId } from "@/lib/auth/current-user";
import { getCharacter } from "@/lib/characters/characters";
import { getPublicImageCatalog } from "@/lib/images/image-catalog";
import { publicCharacterForLineage } from "@/lib/community/published-images";
import { characterUrl } from "@/lib/community/urls";
import { cheapestImageMicro } from "@/components/images/price";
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
  // §01/§03's price floor — the cheapest thing the wallet has to cover, used both
  // for the amber wallet readout and the library's "from $X an image".
  const cheapestMicro = cheapestImageMicro(models);

  return (
    // §01's studio frame is 920px wide — a 300px model column beside the prompt.
    // `max-w-form` (up to 1600px) would stretch the prompt field across a desk.
    <main className="container mx-auto max-w-[960px] px-4 py-8">
      {/* §01 header: back · subject art · subject name · what this screen does ·
          the wallet. "subject context never leaves the header" is the whole point
          of the row — you always know who you are spending money on. */}
      <header className="mb-6 flex items-center gap-3 border-b pb-4">
        <Link
          href={`/characters/${encodeURIComponent(lineageId)}/edit`}
          className="shrink-0 text-[11.5px] text-muted-foreground underline-offset-4 hover:underline pointer-coarse:min-h-11 pointer-coarse:content-center"
        >
          ← Back
        </Link>
        {/* eslint-disable-next-line @next/next/no-img-element -- /api/avatar/<id>
            is an authorizing route, not an optimizable static asset. */}
        <img
          src={character.avatarPath}
          alt=""
          className="size-[34px] shrink-0 rounded-full border object-cover"
        />
        <div className="min-w-0">
          <h1 className="truncate text-[15px] font-bold">{character.name}</h1>
          <p className="font-mono text-[10px] text-muted-foreground">
            generating images of this character
          </p>
        </div>
        <WalletChip
          className="ml-auto shrink-0 font-mono text-[11px]"
          lowBelowMicro={cheapestMicro}
        />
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
        {...(cheapestMicro != null ? { priceFloorMicro: cheapestMicro } : {})}
        publish={{
          characterPublic: publicId !== null,
          ...(publicId ? { characterUrl: characterUrl(publicId, character.name) } : {}),
        }}
      />
    </main>
  );
}
