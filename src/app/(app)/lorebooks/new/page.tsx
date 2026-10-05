import { Page, PageTitle } from "@/components/page";
import { NewLorebookForm } from "./form";

export default function NewLorebookPage() {
  return (
    <Page width="form">
      <header className="mb-8 space-y-1">
        <PageTitle>New lorebook</PageTitle>
        <p className="text-muted-foreground">
          Pick a name now; add entries on the next page.
        </p>
      </header>
      <NewLorebookForm />
    </Page>
  );
}
