"use client";

// The header identity chip (avatar + name ▾) and its picker dropdown/sheet.
// Search auto-focuses on open; sections come from the pure builder. Picking a
// character routes to their studio — sessions/library/canvas swap in place.
// (The community "browse all" foot ships with the community slice.)

import { useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { studioUrl } from "@/lib/app-urls";
import { useEscapeToClose } from "@/lib/hooks/use-escape-to-close";
import { buildStudioSections } from "@/components/studio/studio-picker-sections";
import { cn } from "@/lib/utils";
import type { StudioPickerCharacter } from "@/lib/studio/studio-schema";

export function StudioCharacterPicker({
  current,
  characters,
}: {
  current: { name: string; avatarPath: string };
  characters: StudioPickerCharacter[];
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const searchRef = useRef<HTMLInputElement | null>(null);
  useEscapeToClose(open, () => setOpen(false));

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next) {
      setQuery("");
      setExpanded(new Set());
      // Auto-focus after the portal-free dropdown paints.
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  }

  const sections = buildStudioSections({ query, characters, expanded });

  return (
    <div className="relative min-w-0">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-label={`Choose character — current: ${current.name}`}
        className="flex min-h-9 min-w-0 items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5 text-[13px] font-semibold transition-colors hover:bg-accent pointer-coarse:min-h-11"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- authorizing route */}
        <img src={current.avatarPath} alt="" className="h-6 w-6 flex-none rounded-full border object-cover" />
        <span className="truncate">{current.name}</span>
        <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
      </button>
      {open ? (
        <>
          <div className="fixed inset-0 z-40 max-lg:bg-black/60" onClick={() => setOpen(false)} aria-hidden />
          <div
            className={cn(
              "z-50 flex flex-col overflow-hidden bg-card p-1.5 text-sm shadow-lg",
              "max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:max-h-[80dvh] max-lg:rounded-t-2xl max-lg:border-t max-lg:pb-[max(0.5rem,env(safe-area-inset-bottom))]",
              "lg:absolute lg:left-0 lg:top-full lg:mt-1 lg:max-h-[70vh] lg:w-80 lg:rounded-xl lg:border",
            )}
          >
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search characters…"
              aria-label="Search characters"
              className="m-1 min-h-10 rounded-md border bg-background px-3 text-[13px]"
            />
            <div className="min-h-0 overflow-y-auto">
              {sections.map((section) => (
                <div key={section.key} className="py-1">
                  <div className="px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                    {section.label}
                  </div>
                  {section.rows.length === 0 ? (
                    <p className="px-2.5 py-2 text-xs text-muted-foreground">No matches.</p>
                  ) : (
                    section.rows.map((c) => (
                      <Link
                        key={`${section.key}-${c.ref}`}
                        href={studioUrl(c.ref)}
                        onClick={() => setOpen(false)}
                        className="flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 py-2 text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element -- authorizing route */}
                        <img src={c.avatarPath} alt="" className="h-7 w-7 flex-none rounded-full border object-cover" />
                        <span className="min-w-0 flex-1 truncate">{c.name}</span>
                      </Link>
                    ))
                  )}
                  {section.more > 0 ? (
                    <button
                      type="button"
                      onClick={() => setExpanded(new Set([...expanded, section.key]))}
                      className="flex min-h-9 w-full items-center rounded-lg px-2.5 py-1.5 text-left text-xs text-primary hover:bg-accent/50"
                    >
                      view all ({section.more} more)
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
            <Link
              href="/characters/new"
              onClick={() => setOpen(false)}
              className="flex min-h-11 items-center rounded-lg border-t px-2.5 py-2 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            >
              + New character
            </Link>
          </div>
        </>
      ) : null}
    </div>
  );
}
