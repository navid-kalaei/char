import Link from "next/link";
import { Button } from "@/components/ui/button";
import { CharacterForm } from "../character-form";

export const dynamic = "force-dynamic";

export default function NewCharacterPage() {
  return (
    <main className="container mx-auto max-w-3xl py-10">
      <div className="mb-6">
        <Link href="/library">
          <Button variant="ghost" size="sm">
            ← My characters
          </Button>
        </Link>
      </div>
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">New character</h1>
        <p className="text-muted-foreground">
          Build a character card from scratch — every field SillyTavern accepts. Only a
          name is required; fill in as much or as little as you like.
        </p>
      </header>
      <CharacterForm />
    </main>
  );
}
