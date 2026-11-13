import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicShell } from "@/components/public-shell";
import { characterUrl } from "@/lib/community/urls";
import { ogMetadata } from "@/lib/community/og";
import { publicTagline } from "@/lib/characters/characters";
import {
  CharacterProfile,
  resolveCard,
  resolveCharacter,
  type PageProps,
} from "./character-profile";

/**
 * `/c/[id]` as a PAGE: a hard load, a shared link, a crawler. The body lives in
 * `character-profile.tsx` so the Discover overlay (`(public)/@modal/(.)c/…`) can
 * render the identical component without the shell — see its doc comment.
 */

export const dynamic = "force-dynamic";

export async function generateMetadata(props: PageProps): Promise<Metadata> {
  const { id } = await props.params;
  const row = await resolveCharacter(id);
  // notFound() HERE, not only in the page body — the public-page template's
  // streaming rule (community-profile.md): the status line must be decided
  // before the first flush.
  if (!row || row.archived) notFound();
  if (row.removedKind !== null) {
    // §8.1: tombstones are the thin-content noindex case.
    return {
      title: "Removed character · Char",
      robots: { index: false },
      alternates: { canonical: characterUrl(row.publicId) },
    };
  }
  const character = await resolveCard(row);
  if (!character) notFound();
  // A PAID character's description is behind the unlock — the tagline (the
  // same public blurb every card shows) is all the meta description may carry.
  const blurb = publicTagline(character) || (row.priceMicro === null ? character.description : "");

  return {
    title: `${character.name} — Character · Char`,
    description: blurb.length > 160 ? `${blurb.slice(0, 157)}…` : blurb || undefined,
    alternates: { canonical: characterUrl(row.publicId, character.name) },
    ...ogMetadata("c", row.publicId),
  };
}

export default function CharacterPage(props: PageProps) {
  return (
    <PublicShell>
      <CharacterProfile {...props} presentation="page" />
    </PublicShell>
  );
}
