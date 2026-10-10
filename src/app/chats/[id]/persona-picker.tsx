"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Plus, UserCog } from "lucide-react";
import { ApiError, apiSend } from "@/lib/api-client";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { IconButton, iconButtonClass } from "@/components/ui/icon-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLinkItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { PERSONA_ACTIVE_API } from "@/lib/api-urls";

const NEW_PERSONA_LABEL = "Create a persona";

/** The slim persona view the chat header needs — never the full Persona
 * (its prompt-side fields don't belong in this component's props). */
export interface PersonaRef {
  id: string;
  name: string;
  title: string;
  avatarPath: string | null;
}

/**
 * The header persona control (avatar only, name in the tooltip) and its menu: personas with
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
  /** Restyle for the mobile art-header scrim. */
  scrim?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = personas.find((p) => p.id === activeId) ?? null;
  const label = active ? `Speaking as ${active.name} — switch persona` : "Choose a persona";

  async function change(id: string | null) {
    if (pending || id === activeId) {
      setOpen(false);
      return;
    }
    setPending(true);
    setError(null);
    try {
      await apiSend("PUT", PERSONA_ACTIVE_API, { activeId: id });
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
    // On the mobile art header it is an icon like its row-mates (H4): a text
    // pill there is 44px tall and never shrinks, so the collapsed bar gave it
    // the room the character's name needed — "Se…" at phone-sm (VT-099).
    if (scrim) {
      return (
        <Link
          href="/personas/new"
          aria-label={NEW_PERSONA_LABEL}
          title={NEW_PERSONA_LABEL}
          className={iconButtonClass("scrim")}
        >
          {/* The Personas nav icon, not UserPlus: "person +" read as "add
              someone to this chat", not "who you play as" (M-19). */}
          <UserCog className="h-4 w-4" aria-hidden />
        </Link>
      );
    }
    return (
      <Link
        href="/personas/new"
        className={cn(
          // nowrap: in the centred header grid (B3) the controls column is only
          // as wide as its content's min, which wrapped "+ persona" to two lines.
          "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-dashed px-2.5 py-1 text-xs text-muted-foreground hover:bg-accent",
        )}
      >
        + persona
      </Link>
    );
  }

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setError(null);
      }}
    >
      {/* Avatar-only: one icon-button among the header's five (audit H4). The
          name lives in the label/tooltip and the composer hint line. */}
      <DropdownMenuTrigger
        render={<IconButton variant={scrim ? "scrim" : "header"} aria-label={label} title={label} />}
      >
        <Avatar className="h-6 w-6">
          {active?.avatarPath ? <AvatarImage src={active.avatarPath} alt="" /> : null}
          <AvatarFallback className="text-[9px] font-semibold">
            {(active?.name ?? "You").slice(0, 2).toUpperCase()}
          </AvatarFallback>
        </Avatar>
      </DropdownMenuTrigger>
      {/* ph-no-capture: portaled to <body>, outside the room's block. */}
      <DropdownMenuContent align="end" className="ph-no-capture w-56">
        {personas.map((p) => (
          <DropdownMenuItem
            key={p.id}
            disabled={pending}
            aria-current={p.id === activeId ? "true" : undefined}
            // Stay open while the switch is in flight, so a failure shows here.
            closeOnClick={false}
            onClick={() => void change(p.id)}
            className={cn(p.id === activeId ? "bg-accent" : "text-muted-foreground")}
          >
            <Avatar className="h-6 w-6">
              {p.avatarPath ? <AvatarImage src={p.avatarPath} alt={p.name} /> : null}
              <AvatarFallback className="text-[9px] font-semibold">
                {p.name.slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            <span className="min-w-0 flex-1 truncate">
              {p.name}
              {p.title ? <span className="text-muted-foreground"> — {p.title}</span> : null}
            </span>
            {p.id === activeId ? <Check className="h-3.5 w-3.5 text-primary" /> : null}
          </DropdownMenuItem>
        ))}
        {activeId ? (
          <DropdownMenuItem
            disabled={pending}
            closeOnClick={false}
            onClick={() => void change(null)}
            className="text-muted-foreground"
          >
            No persona
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuLinkItem render={<Link href="/personas/new" />} className="text-primary">
          <Plus className="size-4" aria-hidden />
          New persona
        </DropdownMenuLinkItem>
        {error ? (
          <p className="px-2.5 pb-1 text-xs text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
