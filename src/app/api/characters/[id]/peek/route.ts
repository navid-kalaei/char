import { NextResponse } from "next/server";
import { accountDisplayName, withUser } from "@/lib/auth/current-user";
import { getCharacterById } from "@/lib/characters/characters";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { originIdeaForLineage } from "@/lib/characters/creator-store";
import { listPersonas } from "@/lib/personas/personas";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { buildCharacterPeek } from "@/components/discover/peek-data";
import { chatUrl } from "@/lib/app-urls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * The peek dialog's payload for one of the caller's OWN characters ([id] = the
 * humane short ref). The library carries this on every card; /chats lists
 * chats, not characters, so it asks here on open instead of shipping every
 * character's prose once per chat row. Same builder as the library, so the two
 * dialogs can't disagree. `resolveLineageRef` is `userId`-scoped: a foreign ref
 * is the same 404 as an unknown one (A10).
 */
export const GET = withUser(async (_req, { params }: Ctx, userId) => {
  const resolved = await resolveLineageRef(userId, decodeURIComponent((await params).id));
  const character = resolved ? await getCharacterById(userId, resolved.id) : null;
  if (!resolved || !character) {
    return NextResponse.json({ error: "Character not found." }, { status: 404 });
  }
  const [personas, accountName, origin] = await Promise.all([
    listPersonas(userId),
    accountDisplayName(userId),
    originIdeaForLineage(userId, resolved.id),
  ]);
  const active = personas.personas.find((p) => p.id === personas.activeId) ?? null;
  const userName = resolveUserName(active?.name, accountName);
  // The bare chat URL resumes the latest conversation (ChatRoom), so it is the
  // right "Continue chatting" door without a second query for the resume ref.
  return NextResponse.json(
    buildCharacterPeek(character, userName, { saved: true, href: chatUrl(character.id), origin }),
  );
});
