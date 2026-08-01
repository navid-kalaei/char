import Link from "next/link";
import { notFound } from "next/navigation";
import { FooterLegalLine } from "@/components/app-footer";
import { requireUserId } from "@/lib/auth/current-user";
import { readAdminSettings } from "@/lib/settings/settings";
import { getCharacter } from "@/lib/characters/characters";
import { getPublicImageCatalog } from "@/lib/images/image-catalog";
import { publicCharacterForLineage } from "@/lib/community/published-images";
import { characterUrl } from "@/lib/community/urls";
import { CharacterImageStudio } from "./character-image-studio";

export const dynamic = "force-dynamic";

/**
 * The character-rooted image studio (community slice 2c, relaid to Hi-Fi v2).
 *
 * Inside the `(app)` route group, so it inherits that layout's gates (auth, the
 * 18+ lockout, onboarding) — the route-group trap in CLAUDE.md is exactly the
 * mistake a new top-level route makes. `requireUserId()` is still called here
 * because ownership of THIS character is a page-level fact, not a layout one.
 *
 * The roster is resolved server-side (no client waterfall before the first
 * paint), through the public projection — provider, checkpoint and render params
 * never enter the RSC payload.
 *
 * NO WALLET READOUT anywhere on this page (Hi-Fi v2 hard rule): money speaks
 * only through the composer's model-chip price and the amber shortfall banner.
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
  const [models, publicId, adminSettings] = await Promise.all([
    getPublicImageCatalog(),
    publicCharacterForLineage(userId, lineageId),
    // The legal line's helpline copy — normally the ROOT footer's job, but
    // AppFooter suppresses itself on this route (a full-height surface, like
    // /chat) and the line renders inside the stack below instead.
    readAdminSettings(),
  ]);

  return (
    // Hi-Fi v2: one full-width vertical stack — header → viewer → filmstrip →
    // composer → legal line, nothing beside anything. From `lg` up the stack
    // OWNS the viewport (h-dvh, no page scroll): the viewer band flexes to the
    // leftover height and the image caps to it. On a phone the stack flows and
    // the composer sticks.
    <main className="mx-auto flex w-full max-w-[1400px] flex-col lg:h-dvh lg:overflow-hidden">
      <header className="flex flex-none items-center gap-3 border-b px-5 py-3">
        <Link
          href={`/characters/${encodeURIComponent(lineageId)}/edit`}
          className="shrink-0 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline pointer-coarse:min-h-11 pointer-coarse:content-center"
        >
          ← Back
        </Link>
        {/* eslint-disable-next-line @next/next/no-img-element -- /api/avatar/<id>
            is an authorizing route, not an optimizable static asset. */}
        <img
          src={character.avatarPath}
          alt=""
          className="h-8 w-8 flex-none rounded-full border object-cover"
        />
        <span className="truncate text-sm font-bold">
          {character.name}{" "}
          <span className="text-xs font-normal text-muted-foreground">· Image studio</span>
        </span>
      </header>

      <CharacterImageStudio
        lineageId={lineageId}
        name={character.name}
        description={character.description}
        personality={character.personality ?? ""}
        tags={character.tags.join(", ")}
        // "Reuse this prompt" hands the studio a prompt + model to start from —
        // the field arrives pre-filled and the wand stays untriggered.
        initialPrompt={sp?.prompt}
        initialModelId={sp?.model}
        models={models}
        publish={{
          characterPublic: publicId !== null,
          ...(publicId ? { characterUrl: characterUrl(publicId, character.name) } : {}),
        }}
      />
      {/* The root AppFooter returns null on this route; the same single-source
          legal line lives IN the stack so it is always visible, scroll-free. */}
      <FooterLegalLine
        helplineText={adminSettings.helplineText}
        helplineUrl={adminSettings.helplineUrl}
        className="flex-none py-2.5"
      />
      {/* Keeps the sticky composer + legal line clear of the fixed mobile tab
          bar at page end. Inline style, not an arbitrary class (Turbopack
          mangling bug). */}
      <div aria-hidden className="flex-none sm:hidden" style={{ height: "calc(64px + env(safe-area-inset-bottom))" }} />
    </main>
  );
}
