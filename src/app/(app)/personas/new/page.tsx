import { Page, PageTitle } from "@/components/page";
import { PersonaForm } from "../persona-form";

export default function NewPersonaPage() {
  return (
    <Page width="form">
      <header className="mb-8 space-y-1">
        <PageTitle>New persona</PageTitle>
        <p className="text-muted-foreground">
          Personas are <em>you</em>: name, description, avatar, and how that info is
          fed to the model.
        </p>
      </header>
      <PersonaForm />
    </Page>
  );
}
