import { notFound } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { getLorebook, resolveLorebookRef } from "@/lib/lorebooks/lorebooks";
import { listCharacters } from "@/lib/characters/characters";
import { LorebookEditor } from "./editor";

export const dynamic = "force-dynamic";

export default async function LorebookDetail(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ref = decodeURIComponent(params.id);
  const userId = await requireUserId();
  // [id] is the lorebook's humane short id — the ONLY form this page resolves.
  const resolved = await resolveLorebookRef(userId, ref);
  if (!resolved) notFound();
  const book = await getLorebook(userId, resolved.id);
  if (!book) notFound();
  const characters = await listCharacters(userId);

  return (
    <main className="container mx-auto max-w-form py-10">
      <LorebookEditor
        book={book}
        characters={characters
          .filter((c) => !c.archived)
          .map((c) => ({ id: c.id, name: c.name }))}
      />
    </main>
  );
}
