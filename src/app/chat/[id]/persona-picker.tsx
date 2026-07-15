"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useState } from "react";
import { ApiError, apiSend } from "@/lib/api-client";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Select } from "@/components/ui/select";
import type { Persona } from "@/lib/personas/persona-types";

interface PersonaPickerProps {
  personas: Persona[];
  activeId: string | null;
}

export function PersonaPicker({ personas, activeId }: PersonaPickerProps) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = personas.find((p) => p.id === activeId) ?? null;

  async function change(id: string) {
    setPending(true);
    setError(null);
    try {
      await apiSend("POST", "/api/personas/active", { activeId: id || null });
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't switch persona.");
    } finally {
      setPending(false);
    }
  }

  if (personas.length === 0) {
    return (
      <Link
        href="/personas/new"
        className="flex items-center gap-2 rounded-md border border-dashed px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent"
      >
        + Add a persona
      </Link>
    );
  }

  return (
    <div className="flex flex-col gap-1">
    <div className="flex items-center gap-2">
      <Avatar className="h-8 w-8">
        {active?.avatarPath ? (
          <AvatarImage src={active.avatarPath} alt={active.name} />
        ) : null}
        <AvatarFallback>
          {(active?.name ?? "?").slice(0, 2).toUpperCase()}
        </AvatarFallback>
      </Avatar>
      <Select
        value={activeId ?? ""}
        onChange={(e) => change(e.target.value)}
        disabled={pending}
        className="h-9 w-auto min-w-0 flex-1 text-xs sm:flex-none sm:min-w-[160px]"
      >
        <option value="">No persona</option>
        {personas.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {p.title ? ` — ${p.title}` : ""}
          </option>
        ))}
      </Select>
      <Link
        href="/personas"
        className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent"
      >
        manage
      </Link>
    </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
