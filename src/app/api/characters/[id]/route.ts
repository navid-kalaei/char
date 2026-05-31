import { NextResponse } from "next/server";
import { deleteCharacterCard } from "@/lib/characters";
import { archiveCharacter, restoreCharacter } from "@/lib/character-archive";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: { id: string };
}

/**
 * Archive or restore a character (reversible, loob-side only).
 * Body: { archived: boolean }.
 */
export async function PATCH(req: Request, { params }: Ctx) {
  const id = decodeURIComponent(params.id);
  let body: { archived?: boolean };
  try {
    body = (await req.json()) as { archived?: boolean };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (typeof body.archived !== "boolean") {
    return NextResponse.json(
      { error: "Body must include { archived: boolean }" },
      { status: 400 }
    );
  }
  try {
    if (body.archived) {
      await archiveCharacter(id);
    } else {
      await restoreCharacter(id);
    }
    return NextResponse.json({ id, archived: body.archived });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to update character";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

/**
 * Permanently delete a character (irreversible). Also clears its loob-side
 * chats unless ?deleteChats=false is passed.
 */
export async function DELETE(req: Request, { params }: Ctx) {
  const id = decodeURIComponent(params.id);
  const deleteChats = new URL(req.url).searchParams.get("deleteChats") !== "false";
  try {
    await deleteCharacterCard(id, { deleteChats });
    return NextResponse.json({ id, deleted: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to delete character";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
