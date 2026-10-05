import { Page } from "@/components/page";
import { notFound } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { getLorebook } from "@/lib/lorebooks/lorebooks";
import { listCharacters } from "@/lib/characters/characters";
import { LorebookEditor } from "./editor";

export const dynamic = "force-dynamic";

export default async function LorebookDetail(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const ref = decodeURIComponent(params.id);
  const userId = await requireUserId();
  // [id] is the lorebook's humane short id — the ONLY form this page resolves,
  // and now the store's own key, so there is no resolve step to do first.
  const book = await getLorebook(userId, ref);
  if (!book) notFound();
  const characters = await listCharacters(userId);

  return (
    <Page width="form">
      <LorebookEditor
        book={book}
        characters={characters
          .filter((c) => !c.archived)
          .map((c) => ({ id: c.id, name: c.name }))}
      />
    </Page>
  );
}
