"use client";

// The Build sheet's Lore card (§03): the build's hand as removable rows —
// title + trigger keys, per-row ✕ and ✎. "No lore" is the deletion of rows,
// not a setting; deep editing stays on the lore page (side door).

import { useRef, useState } from "react";
import Link from "next/link";
import { X, Pencil } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { lorebookEditorUrl } from "@/lib/app-urls";
import type { CreatorBuildDetailWire, CreatorChargeState } from "@/lib/characters/creator-schema";
import {
  ICO_CLASS,
  phaseOf,
  SectionChrome,
  SectionFailed,
  SectionShell,
  ShimmerLines,
} from "./build-section-card";

type LoreEntry = NonNullable<CreatorBuildDetailWire["lore"]>["entries"][number];

export function BuildLoreCard({
  state,
  lore,
  loreRestorable,
  canEdit,
  charge,
  busy,
  notice,
  onReroll,
  onRetry,
  onRestore,
  onSaveEntry,
  onDeleteEntry,
  dataSection,
}: {
  state: string | undefined;
  lore: CreatorBuildDetailWire["lore"];
  loreRestorable: boolean;
  canEdit: boolean;
  /** Decides the retry's cost sentence (free vs re-reserves). */
  charge: CreatorChargeState | null;
  busy: boolean;
  notice?: React.ReactNode;
  onReroll: () => void;
  onRetry: () => void;
  onRestore: () => void;
  onSaveEntry: (entryId: string, patch: { title: string; keys: string[]; content: string }) => Promise<void>;
  onDeleteEntry: (entryId: string) => Promise<void>;
  dataSection?: string;
}) {
  const phase = phaseOf(state);
  return (
    <SectionShell phase={phase} dataSection={dataSection}>
      <SectionChrome
        title="World & lore — the lorebook"
        phase={phase}
        busy={busy}
        canEdit={canEdit}
        hasRestore={loreRestorable}
        onReroll={onReroll}
        onRestore={onRestore}
      />
      {phase === "queued" ? (
        <p className="text-[12px] leading-relaxed text-muted-foreground">
          queued — distills 4–8 entries (places, names, secrets) from the finished story · lands as
          removable rows with trigger keys · runs in parallel with Voice
        </p>
      ) : phase === "failed" ? (
        <SectionFailed section="lore" charge={charge} onRetry={onRetry} busy={busy} />
      ) : (
        <>
          {(phase === "writing" || busy) && !lore?.entries.length ? <ShimmerLines /> : null}
          <ul className="flex flex-col gap-1.5">
            {(lore?.entries ?? []).map((entry) => (
              <LoreRow
                key={entry.id}
                entry={entry}
                canEdit={canEdit}
                onSave={(patch) => onSaveEntry(entry.id, patch)}
                onDelete={() => void onDeleteEntry(entry.id)}
              />
            ))}
          </ul>
          {phase === "done" && !lore?.entries.length ? (
            <p className="text-[12px] text-muted-foreground">No lore rows — this character travels light.</p>
          ) : null}
          {lore ? (
            <Link
              href={lorebookEditorUrl(lore.bookRef)}
              className="self-start text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground"
            >
              deep editing on the lore page →
            </Link>
          ) : null}
        </>
      )}
      {notice}
    </SectionShell>
  );
}

function LoreRow({
  entry,
  canEdit,
  onSave,
  onDelete,
}: {
  entry: LoreEntry;
  canEdit: boolean;
  onSave: (patch: { title: string; keys: string[]; content: string }) => Promise<void>;
  onDelete: () => void;
}) {
  const [draft, setDraft] = useState<{ title: string; keys: string; content: string } | null>(null);
  const committing = useRef(false);

  async function commit(d: { title: string; keys: string; content: string }) {
    if (committing.current) return;
    const keys = d.keys
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean);
    committing.current = true;
    try {
      await onSave({ title: d.title.trim(), keys, content: d.content });
    } finally {
      committing.current = false;
    }
    setDraft(null);
  }

  if (draft) {
    return (
      <li
        className="flex flex-col gap-1.5 rounded-lg border bg-background/50 p-2.5"
        onBlur={(e) => {
          if (e.currentTarget.contains(e.relatedTarget)) return;
          void commit(draft);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setDraft(null);
        }}
      >
        <div className="flex flex-wrap gap-1.5">
          <Input
            autoFocus
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            aria-label="Entry title"
            placeholder="title"
            className="h-8 flex-1 text-[12px]"
          />
          <Input
            value={draft.keys}
            onChange={(e) => setDraft({ ...draft, keys: e.target.value })}
            aria-label="Trigger keys (comma-separated)"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="trigger keys, comma-separated"
            className="h-8 flex-1 font-mono text-[11px]"
          />
        </div>
        <Textarea
          value={draft.content}
          rows={3}
          onChange={(e) => setDraft({ ...draft, content: e.target.value })}
          aria-label="Entry content"
          className="text-[12px]"
        />
        <p className="font-mono text-[10px] text-muted-foreground">commits when you click away</p>
      </li>
    );
  }

  return (
    <li className="group/row flex items-start gap-2 rounded-lg border bg-background/50 px-2.5 py-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12.5px] font-medium">{entry.title || "Untitled entry"}</p>
        <p className="truncate font-mono text-[10px] text-muted-foreground">{entry.keys.join(" · ")}</p>
      </div>
      {canEdit ? (
        <span className="flex shrink-0 gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100">
          <IconButton
            aria-label={`Edit lore entry ${entry.title}`}
            className={ICO_CLASS}
            onClick={() => setDraft({ title: entry.title, keys: entry.keys.join(", "), content: entry.content })}
          >
            <Pencil className="h-3 w-3" />
          </IconButton>
          <IconButton
            aria-label={`Remove lore entry ${entry.title}`}
            className={ICO_CLASS}
            onClick={onDelete}
          >
            <X className="h-3 w-3" />
          </IconButton>
        </span>
      ) : null}
    </li>
  );
}
