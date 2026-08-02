import { PersonaForm } from "../persona-form";

export default function NewPersonaPage() {
  return (
    <main className="container mx-auto max-w-form py-10">
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">New persona</h1>
        <p className="text-muted-foreground">
          Personas are <em>you</em>: name, description, avatar, and how that info is
          fed to the model.
        </p>
      </header>
      <PersonaForm />
    </main>
  );
}
