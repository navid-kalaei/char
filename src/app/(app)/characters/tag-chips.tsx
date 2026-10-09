"use client";

// The tag chip editor and its category-browser overlay.
//
// Deviation from the source design, decided with the owner: the design makes tags
// REQUIRED and closed to a 55-tag catalog. Here the catalog is a *suggestion* set —
// tags stay optional and free text is still accepted — so imported cards' arbitrary
// tags and Discover's themed rows keep working with no migration.

import { useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { cn } from "@/lib/utils";
import {
  ALL_CATALOG_TAGS,
  POPULAR_TAGS,
  TAG_CATALOG,
  addTag,
} from "@/lib/characters/tag-catalog";

/** A selected tag, removable. Tap target grows on coarse pointers. */
function SelectedChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-primary py-1 pl-3 pr-1 text-xs font-semibold text-primary-foreground">
      {label}
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove tag ${label}`}
        className="inline-flex h-5 w-5 items-center justify-center rounded-full opacity-60 transition hover:opacity-100 pointer-coarse:h-7 pointer-coarse:w-7"
      >
        <X className="h-3 w-3" />
      </button>
    </span>
  );
}

/** An unselected suggestion. */
function SuggestChip({
  label,
  onAdd,
  selected = false,
}: {
  label: string;
  onAdd: () => void;
  selected?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onAdd}
      aria-pressed={selected}
      className={cn(
        "rounded-full border px-3 py-1 text-xs font-medium transition pointer-coarse:py-2",
        selected
          ? "border-primary bg-primary text-primary-foreground"
          : "border-input text-muted-foreground hover:border-primary/50 hover:text-primary",
      )}
    >
      {label}
    </button>
  );
}

/**
 * The chip editor: selected chips, a free-text add, the inline "Popular" row, and
 * the link that opens the full category browser.
 */
export function TagChipEditor({
  tags,
  onChange,
  /** Compact form used inside the review screen's Tags field. */
  compact = false,
}: {
  tags: string[];
  onChange: (tags: string[]) => void;
  compact?: boolean;
}) {
  const [browserOpen, setBrowserOpen] = useState(false);
  const [draft, setDraft] = useState("");

  function add(tag: string) {
    const next = addTag(tags, tag);
    if (next !== tags) onChange(next);
  }
  function remove(tag: string) {
    onChange(tags.filter((t) => t !== tag));
  }
  function commitDraft() {
    add(draft);
    setDraft("");
  }

  const popular = POPULAR_TAGS.filter((t) => !tags.includes(t));

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-background/40 p-2">
        {tags.map((tag) => (
          <SelectedChip key={tag} label={tag} onRemove={() => remove(tag)} />
        ))}
        <Input
          value={draft}
          onChange={(e) => {
            // Android keyboards report a typed comma as key "Unidentified", so the
            // keydown below never sees it and the comma lands in the value. Commit
            // everything before the last comma here (a pasted "a, b" too).
            const parts = e.target.value.split(",");
            const rest = parts.pop() ?? "";
            if (parts.length) {
              const next = parts.reduce(addTag, tags);
              if (next !== tags) onChange(next);
            }
            setDraft(rest);
          }}
          onKeyDown={(e) => {
            // Enter/comma commit a tag; Backspace on an empty box removes the last
            // one — the interaction people expect from a chip field.
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              commitDraft();
            } else if (e.key === "Backspace" && !draft && tags.length) {
              onChange(tags.slice(0, -1));
            }
          }}
          onBlur={commitDraft}
          placeholder={tags.length ? "Add another…" : "Type a tag, or pick one below"}
          aria-label="Add a tag"
          // Enter adds the tag and stays here — a plain return key, not the
          // "next"/"go" a phone would infer from the surrounding form.
          enterKeyHint="enter"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="h-8 min-w-[10rem] flex-1 border-0 bg-transparent px-1 shadow-none focus-visible:ring-0"
        />
      </div>

      {popular.length ? (
        <div className="flex flex-wrap items-center gap-2">
          {!compact ? (
            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Popular
            </span>
          ) : null}
          {popular.map((tag) => (
            <SuggestChip key={tag} label={tag} onAdd={() => add(tag)} />
          ))}
        </div>
      ) : null}

      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-auto px-0 text-xs text-primary hover:bg-transparent hover:underline"
        onClick={() => setBrowserOpen(true)}
      >
        Browse all {ALL_CATALOG_TAGS.length} tags by category
        <ChevronDown aria-hidden className="h-3.5 w-3.5" />
      </Button>

      <TagBrowser
        open={browserOpen}
        selected={tags}
        onToggle={(tag) => (tags.includes(tag) ? remove(tag) : add(tag))}
        onClose={() => setBrowserOpen(false)}
      />
    </div>
  );
}

/** The full catalog overlay — one collapsible group per category. */
function TagBrowser({
  open,
  selected,
  onToggle,
  onClose,
}: {
  open: boolean;
  selected: string[];
  onToggle: (tag: string) => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        <>
          All tags{" "}
          <span className="font-normal text-muted-foreground">
            · {ALL_CATALOG_TAGS.length} in {TAG_CATALOG.length} categories
          </span>
        </>
      }
      footer={
        <Button type="button" onClick={onClose}>
          Done ({selected.length} selected)
        </Button>
      }
    >
      <div className="space-y-2">
        {TAG_CATALOG.map((group, i) => {
          const picked = group.tags.filter((t) => selected.includes(t)).length;
          return (
            <details
              key={group.label}
              open={i === 0}
              className="group rounded-lg border bg-background/40"
            >
              <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-sm">
                <span className="text-muted-foreground transition group-open:rotate-90">▸</span>
                <span className="font-medium">{group.label}</span>
                <span className="text-xs text-muted-foreground">{group.tags.length}</span>
                {picked ? (
                  <span className="ml-auto rounded-full bg-primary px-2 py-0.5 text-[10px] font-bold text-primary-foreground">
                    {picked}
                  </span>
                ) : null}
              </summary>
              <div className="flex flex-wrap gap-2 border-t px-3 py-3">
                {group.tags.map((tag) => (
                  <SuggestChip
                    key={tag}
                    label={tag}
                    selected={selected.includes(tag)}
                    onAdd={() => onToggle(tag)}
                  />
                ))}
              </div>
            </details>
          );
        })}
      </div>
    </Modal>
  );
}
