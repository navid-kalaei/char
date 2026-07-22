import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { getPersona, listPersonas } from "@/lib/personas/personas";
import { Button } from "@/components/ui/button";
import { PersonaForm } from "../persona-form";

export const dynamic = "force-dynamic";

export default async function EditPersonaPage(
  props: {
    params: Promise<{ id: string }>;
  }
) {
  const params = await props.params;
  const userId = await requireUserId();
  const persona = await getPersona(userId, params.id);
  if (!persona) notFound();
  const { defaultId } = await listPersonas(userId);

  return (
    <main className="container mx-auto max-w-form py-10">
      <div className="mb-6">
        <Link href="/personas">
          <Button variant="ghost" size="sm">
            ← Personas
          </Button>
        </Link>
      </div>
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">
          Edit persona — {persona.name}
        </h1>
      </header>
      <PersonaForm persona={persona} isDefault={persona.id === defaultId} />
    </main>
  );
}
