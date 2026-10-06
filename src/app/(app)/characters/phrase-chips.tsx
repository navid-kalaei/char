"use client";

// A plain list-of-short-phrases input as chips: type, Enter or comma adds,
// Backspace on an empty draft removes the last, × removes one. Used for the
// card's desire lists (kinks / turn-ons / turn-offs). Deliberately NOT
// `TagChipEditor`: that one carries the tag catalog's "Popular" row and the
// category browser, which are wrong suggestions for a kink list.

import { useState } from "react";
import { X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { DESIRE_LIST_MAX, DESIRE_PHRASE_MAX_CHARS } from "@/lib/characters/character-card";

export function PhraseChips({
  label,
  value,
  onChange,
  placeholder,
}: {
  /** Accessible name for the input and the chip list. */
  label: string;
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState("");
  const full = value.length >= DESIRE_LIST_MAX;

  function commitAll(phrases: string[]) {
    let next = value;
    for (const raw of phrases) {
      const s = raw.trim().slice(0, DESIRE_PHRASE_MAX_CHARS);
      if (!s || next.length >= DESIRE_LIST_MAX) continue;
      if (next.some((v) => v.toLowerCase() === s.toLowerCase())) continue;
      next = [...next, s];
    }
    if (next !== value) onChange(next);
  }

  function commit() {
    setDraft("");
    commitAll([draft]);
  }

  // The label heads the group, above its chips: the chips sit above their
  // input, so with only the input's placeholder to name a list, each group's
  // chips read as belonging to the input BEFORE them (VT-102) — and a full
  // list's placeholder ("Up to 12") names nothing at all.
  return (
    <div className="flex flex-col gap-2">
      <span aria-hidden className="text-xs font-medium text-muted-foreground">{label}</span>
      {value.length > 0 ? (
        <ul aria-label={label} className="flex flex-wrap gap-1.5">
          {value.map((item) => (
            <li
              key={item}
              className="inline-flex items-center gap-1 rounded-full border bg-background/40 py-1 pl-3 pr-1 text-xs"
            >
              {item}
              <button
                type="button"
                onClick={() => onChange(value.filter((v) => v !== item))}
                aria-label={`Remove ${item}`}
                className="inline-flex h-5 w-5 items-center justify-center rounded-full opacity-60 transition hover:opacity-100 focus-visible:opacity-100 pointer-coarse:h-7 pointer-coarse:w-7"
              >
                <X className="h-3 w-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <Input
        aria-label={label}
        value={draft}
        maxLength={DESIRE_PHRASE_MAX_CHARS}
        disabled={full}
        placeholder={full ? `Up to ${DESIRE_LIST_MAX}` : (placeholder ?? "Type a phrase, Enter to add")}
        // Android keyboards report a typed comma as key "Unidentified", so the
        // keydown below never sees it and the comma lands in the value. Commit
        // everything before the last comma here (a pasted "a, b" too).
        onChange={(e) => {
          const parts = e.target.value.split(",");
          const rest = parts.pop() ?? "";
          if (parts.length) commitAll(parts);
          setDraft(rest);
        }}
        // Enter adds the phrase and stays here — a plain return key, not the
        // "next"/"go" a phone would infer from the surrounding form.
        enterKeyHint="enter"
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            commit();
          } else if (e.key === "Backspace" && !draft && value.length) {
            onChange(value.slice(0, -1));
          }
        }}
        onBlur={commit}
      />
    </div>
  );
}
