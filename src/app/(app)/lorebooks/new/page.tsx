import { NewLorebookForm } from "./form";

export default function NewLorebookPage() {
  return (
    <main className="container mx-auto max-w-form py-10">
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">New lorebook</h1>
        <p className="text-muted-foreground">
          Pick a name now; add entries on the next page.
        </p>
      </header>
      <NewLorebookForm />
    </main>
  );
}
