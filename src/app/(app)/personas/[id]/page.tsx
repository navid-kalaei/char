import { notFound } from "next/navigation";
import { getSession, requireUserId } from "@/lib/auth/current-user";
import { getPersona, listPersonas, resolvePersonaRef } from "@/lib/personas/personas";
import { publishedStateForPersona } from "@/lib/community/published-personas";
import { PersonaForm } from "../persona-form";

export const dynamic = "force-dynamic";

export default async function EditPersonaPage(
  props: {
    params: Promise<{ id: string }>;
  }
) {
  const params = await props.params;
  const ref = decodeURIComponent(params.id);
  const userId = await requireUserId();
  // [id] is the persona's humane short id — the ONLY form this page resolves.
  const resolved = await resolvePersonaRef(userId, ref);
  if (!resolved) notFound();
  const persona = await getPersona(userId, resolved.id);
  if (!persona) notFound();
  const [{ defaultId }, published, session] = await Promise.all([
    listPersonas(userId),
    publishedStateForPersona(userId, persona.id),
    getSession(),
  ]);
  const user = session?.user;

  return (
    <main className="container mx-auto max-w-form py-10">
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">
          Edit persona — {persona.name}
        </h1>
      </header>
      <PersonaForm
        persona={persona}
        isDefault={persona.id === defaultId}
        published={published}
        publisher={user ? { name: user.name, handle: user.handle ?? null } : null}
      />
    </main>
  );
}
