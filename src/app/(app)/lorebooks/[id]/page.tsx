import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { getLorebook } from "@/lib/lorebooks/lorebooks";
import { listCharacters } from "@/lib/characters/characters";
import { Button } from "@/components/ui/button";
import { LorebookEditor } from "./editor";

export const dynamic = "force-dynamic";

export default async function LorebookDetail(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const userId = await requireUserId();
  const book = await getLorebook(userId, params.id);
  if (!book) notFound();
  const characters = await listCharacters(userId);

  return (
    <main className="container mx-auto max-w-form py-10">
      <div className="mb-6">
        <Link href="/lorebooks">
          <Button variant="ghost" size="sm">
            ← Lorebooks
          </Button>
        </Link>
      </div>
      <LorebookEditor
        book={book}
        characters={characters
          .filter((c) => !c.archived)
          .map((c) => ({ id: c.id, name: c.name }))}
      />
    </main>
  );
}
