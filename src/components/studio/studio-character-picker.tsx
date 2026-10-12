"use client";

// The header identity chip (avatar + name ▾) and its picker dropdown/sheet.
// Search auto-focuses on open; sections come from the pure builder. Picking an
// OWN character routes to their studio — sessions/library/canvas swap in
// place. Community rows (slice 4) are buttons, not links: picking one clones
// it into the library first, then lands in the clone's studio.

import { useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { IDEA_NEW_PATH, studioUrl } from "@/lib/app-urls";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { PillMenu } from "@/components/studio/pill-menu";
import {
  buildCommunitySection,
  buildStudioSections,
} from "@/components/studio/studio-picker-sections";
import {
  StudioCommunityBrowseModal,
  useCloneAndGo,
} from "@/components/studio/studio-community-browse";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import type {
  StudioCommunityList,
  StudioPickerCharacter,
} from "@/lib/studio/studio-schema";

export function StudioCharacterPicker({
  current,
  characters,
  community,
  bare = false,
}: {
  current: { name: string; avatarPath: string };
  characters: StudioPickerCharacter[];
  /** The first community rows the room rendered with (null = that read
   *  failed); the full, searchable set is the browse modal's. */
  community: StudioCommunityList | null;
  /** Rail identity (5a): 36×44 avatar + name ▾ with no pill chrome. */
  bare?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [browse, setBrowse] = useState(false);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const searchRef = useRef<HTMLInputElement | null>(null);
  const { pick, busyId, error } = useCloneAndGo();
  const coarse = useCoarsePointer();

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next) {
      setQuery("");
      setExpanded(new Set());
      // Auto-focus after the dropdown paints — with a mouse only: on a phone
      // the keyboard would rise over half the list before anyone asked to
      // type (M-22).
      if (!coarse) requestAnimationFrame(() => searchRef.current?.focus());
    }
  }

  const sections = buildStudioSections({ query, characters, expanded });
  // Community section only outside a search: the picker's search is the OWN
  // library; the browse modal has its own community-wide search.
  const communitySection = query.trim() === "" ? buildCommunitySection(community) : null;

  return (
    <div className="relative min-w-0">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-label={`Choose character — current: ${current.name}`}
        className={cn(
          "flex max-w-full min-w-0 items-center gap-2 font-semibold transition-colors",
          bare
            ? // Phone (M-28): one line of the app bar's two-line title; the
              // room draws the avatar beside BOTH lines, so it's hidden here.
              "min-h-6 gap-2.5 text-sm hover:text-foreground lg:min-h-11"
            : "min-h-9 rounded-lg border bg-card px-2.5 py-1.5 text-[13px] hover:bg-accent pointer-coarse:min-h-11",
        )}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- authorizing route */}
        <img
          src={current.avatarPath}
          alt=""
          className={cn(
            "flex-none border object-cover object-top",
            bare ? "h-11 w-9 rounded-lg max-lg:hidden" : "h-6 w-6 rounded-full",
          )}
        />
        <span className="truncate">{current.name}</span>
        <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
      </button>
      <PillMenu
        open={open}
        onClose={() => setOpen(false)}
        label="Choose character"
        className="flex flex-col overflow-hidden p-1.5 max-lg:max-h-[80dvh] lg:left-0 lg:max-h-[70vh] lg:w-80"
      >
            <Input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search characters…"
              aria-label="Search characters"
              enterKeyHint="search"
              autoComplete="off"
              spellCheck={false}
              className="m-1 w-auto"
            />
            <div className="min-h-0 overflow-y-auto">
              {sections.map((section) => (
                <div key={section.key} className="py-1">
                  <div className="px-2.5 py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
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
                        // Same prefetch-race reasoning as the studio home
                        // shelf (app/studio/(index)/page.tsx) — switching to a
                        // character you've never opened in studio before
                        // triggers the same free-grant/opener writes.
                        prefetch={false}
                        className="flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 py-2 text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element -- authorizing route */}
                        <img src={c.avatarPath} alt="" loading="lazy" className="h-7 w-7 flex-none rounded-full border object-cover" />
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
              {communitySection ? (
                <div className="py-1">
                  <div className="px-2.5 py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {communitySection.label}
                  </div>
                  {error ? (
                    <p role="alert" className="px-2.5 py-1 text-xs text-destructive">
                      {error}
                    </p>
                  ) : null}
                  {communitySection.rows.map((c) => (
                    <button
                      key={`community-${c.publicId}`}
                      type="button"
                      onClick={() => void pick(c.publicId)}
                      disabled={busyId !== null}
                      aria-busy={busyId === c.publicId}
                      className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-muted-foreground hover:bg-accent/50 hover:text-foreground disabled:opacity-60"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element -- public-avatar route */}
                      <img src={c.avatarPath} alt="" className="h-7 w-7 flex-none rounded-full border object-cover" />
                      <span className="min-w-0 flex-1 truncate">{c.name}</span>
                      {busyId === c.publicId ? (
                        <span className="shrink-0 text-[11px]">Opening…</span>
                      ) : null}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => {
                // The modal is portaled; close the dropdown under it so the
                // mobile sheet doesn't stack on the picker sheet.
                setOpen(false);
                setBrowse(true);
              }}
              className="flex min-h-11 w-full items-center rounded-lg border-t px-2.5 py-2 text-left text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            >
              Browse all community characters →
            </button>
            <Link
              href={IDEA_NEW_PATH}
              onClick={() => setOpen(false)}
              className="flex min-h-11 items-center rounded-lg px-2.5 py-2 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            >
              + New character
            </Link>
      </PillMenu>
      <StudioCommunityBrowseModal open={browse} onClose={() => setBrowse(false)} />
    </div>
  );
}
