"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, ChevronDown } from "lucide-react";
import { ApiError, apiSend } from "@/lib/api-client";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { useEscapeToClose } from "@/lib/hooks/use-escape-to-close";
import { cn } from "@/lib/utils";
import { PERSONA_ACTIVE_API } from "@/lib/api-urls";

/** The slim persona view the chat header needs — never the full Persona
 * (its prompt-side fields don't belong in this component's props). */
export interface PersonaRef {
  id: string;
  name: string;
  title: string;
  avatarPath: string | null;
}

/**
 * The header persona chip ("as {name}" + avatar) and its popover: personas with
 * avatars, a check on the active one, and "+ New persona". Switching posts the
 * active persona and refreshes; `onSwitched` lets the transcript insert the
 * "now speaking as …" divider on a mid-chat switch.
 */
export function PersonaPicker({
  personas,
  activeId,
  onSwitched,
  scrim = false,
}: {
  personas: PersonaRef[];
  activeId: string | null;
  /** Called with the new speaker name after a successful switch. */
  onSwitched?: (name: string) => void;
  /** Restyle for the mobile art-header scrim (translucent pill). */
  scrim?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEscapeToClose(open, () => setOpen(false));
  const active = personas.find((p) => p.id === activeId) ?? null;

  async function change(id: string | null) {
    if (pending || id === activeId) {
      setOpen(false);
      return;
    }
    setPending(true);
    setError(null);
    try {
      await apiSend("POST", PERSONA_ACTIVE_API, { activeId: id });
      const name = personas.find((p) => p.id === id)?.name ?? "You";
      onSwitched?.(name);
      setOpen(false);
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
        className={cn(
          "flex items-center gap-1.5 rounded-full border border-dashed px-2.5 py-1 text-xs text-muted-foreground hover:bg-accent",
          scrim && "border-border/80 bg-background/75 backdrop-blur-xs"
        )}
      >
        + persona
      </Link>
    );
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={active ? `Speaking as ${active.name}` : "Choose a persona"}
        className={cn(
          "flex items-center gap-1.5 rounded-full border py-0.5 pl-1 pr-2.5 text-xs transition-colors",
          scrim
            ? "border-border/80 bg-background/75 text-foreground backdrop-blur-xs"
            : "bg-card text-foreground hover:bg-accent"
        )}
      >
        <Avatar className="h-5 w-5">
          {active?.avatarPath ? (
            <AvatarImage src={active.avatarPath} alt={active.name} />
          ) : null}
          <AvatarFallback className="text-[8px] font-semibold">
            {(active?.name ?? "You").slice(0, 2).toUpperCase()}
          </AvatarFallback>
        </Avatar>
        <span className="max-w-24 truncate">as {active?.name ?? "You"}</span>
        <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
      </button>
      {open ? (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => setOpen(false)}
            aria-hidden
          />
          <div className="absolute right-0 top-full z-50 mt-1 w-56 rounded-xl border bg-card p-1.5 text-sm shadow-lg">
            {personas.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => change(p.id)}
                disabled={pending}
                className={cn(
                  "flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left lg:min-h-0",
                  p.id === activeId
                    ? "bg-accent"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                  pending && "opacity-60"
                )}
              >
                <Avatar className="h-6 w-6">
                  {p.avatarPath ? <AvatarImage src={p.avatarPath} alt={p.name} /> : null}
                  <AvatarFallback className="text-[9px] font-semibold">
                    {p.name.slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <span className="min-w-0 flex-1 truncate">
                  {p.name}
                  {p.title ? (
                    <span className="text-muted-foreground"> — {p.title}</span>
                  ) : null}
                </span>
                {p.id === activeId ? (
                  <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
                ) : null}
              </button>
            ))}
            {activeId ? (
              <button
                type="button"
                onClick={() => change(null)}
                disabled={pending}
                className="flex min-h-11 w-full items-center rounded-lg px-2.5 py-1.5 text-left text-muted-foreground hover:bg-accent/50 hover:text-foreground lg:min-h-0"
              >
                No persona
              </button>
            ) : null}
            <Link
              href="/personas/new"
              onClick={() => setOpen(false)}
              className="flex min-h-11 items-center rounded-lg px-2.5 py-1.5 text-primary hover:bg-accent/50 lg:min-h-0"
            >
              + New persona
            </Link>
            {error ? (
              <p className="px-2.5 pb-1 text-xs text-destructive" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
