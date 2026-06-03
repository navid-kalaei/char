import { NextResponse } from "next/server";
import { requireUserIdApi } from "@/lib/auth/current-user";
import { publicErrorMessage } from "@/lib/upstream-error";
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
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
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
      await archiveCharacter(userId, id);
    } else {
      await restoreCharacter(userId, id);
    }
    return NextResponse.json({ id, archived: body.archived });
  } catch (err) {
    const message = publicErrorMessage(err, "Failed to update the character. Try again.");
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

/**
 * Permanently delete a character (irreversible). Also clears its loob-side
 * chats unless ?deleteChats=false is passed.
 */
export async function DELETE(req: Request, { params }: Ctx) {
  let userId: string;
  try {
    userId = await requireUserIdApi();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const id = decodeURIComponent(params.id);
  const deleteChats = new URL(req.url).searchParams.get("deleteChats") !== "false";
  try {
    await deleteCharacterCard(userId, id, { deleteChats });
    return NextResponse.json({ id, deleted: true });
  } catch (err) {
    const message = publicErrorMessage(err, "Failed to delete the character. Try again.");
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
