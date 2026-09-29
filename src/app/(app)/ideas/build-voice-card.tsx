"use client";

// The Build sheet's Voice card (§03): first message + alternate greetings as
// swipeable variants (◂ 1/3 ▸, above the greeting) + sample dialogue. The pager is chat's pill in
// its bounded costume; ✎ edits the VISIBLE greeting (and the sample dialogue)
// through the same whole-card blur commit as every prose section.

import { useRef, useState } from "react";
import { SwipePill } from "@/components/ui/swipe-pill";
import { Textarea } from "@/components/ui/textarea";
import { applyTemplating } from "@/lib/prompts/templating";
import type { CharacterCardInputRaw } from "@/lib/characters/character-card";
import {
  ClampedProse,
  phaseOf,
  SectionChrome,
  SectionFailed,
  SectionShell,
  ShimmerLines,
} from "./build-section-card";
import type { CreatorChargeState } from "@/lib/characters/creator-schema";
import type { SaveOutcome } from "./use-build-sheet";

export function BuildVoiceCard({
  state,
  firstMessage,
  alternateGreetings,
  messageExample,
  template,
  canEdit,
  charge,
  busy,
  hasStash,
  notice,
  onCommit,
  onReroll,
  onRetry,
  onRestore,
  dataSection,
}: {
  state: string | undefined;
  firstMessage: string;
  alternateGreetings: string[];
  messageExample: string;
  /** Display-only {{char}}/{{user}} substitution (audit B8) — ✎ edits the
   *  stored text. Same contract as `BuildSectionCard.template`. */
  template: { char: string; user: string };
  canEdit: boolean;
  /** Decides the retry's cost sentence (free vs re-reserves). */
  charge: CreatorChargeState | null;
  busy: boolean;
  hasStash: boolean;
  notice?: React.ReactNode;
  onCommit: (patch: Partial<CharacterCardInputRaw>) => Promise<SaveOutcome>;
  onReroll: () => void;
  onRetry: () => void;
  onRestore: () => void;
  dataSection?: string;
}) {
  const phase = phaseOf(state);
  // idx 0 = the first message; 1..n = alternates (the index maps to card
  // fields, so no filtering). Clamped every render — a voice reroll can
  // shrink the greeting list under a parked index.
  const greetings = [firstMessage, ...alternateGreetings];
  const count = greetings.length;
  const [rawIdx, setIdx] = useState(0);
  const idx = Math.min(rawIdx, count - 1);
  const shown = greetings[idx] ?? "";
  // <START> is SillyTavern's example separator — markup, not dialogue — and
  // may sit inline ("<START>{{user}}: …"), not only on its own line.
  const sampleDialogue = messageExample.replace(/<START>[ \t]*\n?/gi, "\n").trim();

  const [draft, setDraft] = useState<{ greeting: string; example: string } | null>(null);
  const [issue, setIssue] = useState<{ reason: string; message: string } | null>(null);
  const committing = useRef(false);

  async function commit(d: { greeting: string; example: string }) {
    if (committing.current) return;
    if (d.greeting === shown && d.example === messageExample) {
      setDraft(null);
      setIssue(null);
      return;
    }
    committing.current = true;
    const patch: Partial<CharacterCardInputRaw> =
      idx === 0
        ? { firstMessage: d.greeting, messageExample: d.example }
        : {
            alternateGreetings: alternateGreetings.map((g, i) => (i === idx - 1 ? d.greeting : g)),
            messageExample: d.example,
          };
    let out: SaveOutcome;
    try {
      out = await onCommit(patch);
    } finally {
      committing.current = false;
    }
    if (out.ok) {
      setDraft(null);
      setIssue(null);
    } else {
      setIssue(out);
    }
  }

  return (
    <SectionShell phase={phase} dataSection={dataSection}>
      <SectionChrome
        title="Voice — first message, alternate greetings & sample lines"
        phase={phase}
        busy={busy}
        canEdit={canEdit}
        editing={draft != null}
        hasRestore={hasStash}
        onEdit={() => {
          setDraft({ greeting: shown, example: messageExample });
          setIssue(null);
        }}
        onReroll={onReroll}
        onRestore={onRestore}
      />
      {phase === "queued" ? (
        <p className="text-[12px] leading-relaxed text-muted-foreground">
          queued — writes from the finished story · first message + 2–3 alternate greetings as
          swipeable variants (◂ 1/3 ▸) + sample dialogue
        </p>
      ) : phase === "failed" ? (
        <SectionFailed section="voice" charge={charge} onRetry={onRetry} busy={busy} />
      ) : draft != null ? (
        <div
          className="flex flex-col gap-1.5"
          onBlur={(e) => {
            if (e.currentTarget.contains(e.relatedTarget)) return;
            void commit(draft);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setDraft(null);
              setIssue(null);
            }
          }}
        >
          <Textarea
            autoFocus
            value={draft.greeting}
            rows={5}
            onChange={(e) => setDraft({ ...draft, greeting: e.target.value })}
            aria-label={idx === 0 ? "Edit first message" : `Edit greeting ${idx + 1}`}
            className="text-[12.5px] leading-relaxed"
          />
          <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
            sample dialogue
          </span>
          <Textarea
            value={draft.example}
            rows={4}
            onChange={(e) => setDraft({ ...draft, example: e.target.value })}
            aria-label="Edit sample dialogue"
            className="font-mono text-[11.5px] leading-relaxed"
          />
          {issue ? (
            <p role="alert" className="flex flex-wrap items-center gap-2 text-[11px] text-warning">
              {issue.message}
              {/* Same explicit way forward as the prose cards. */}
              {issue.reason === "conflict" ? (
                <button
                  type="button"
                  className="rounded-md border px-2 py-0.5 font-medium hover:bg-accent pointer-coarse:min-h-11"
                  onClick={() => void commit(draft)}
                >
                  save
                </button>
              ) : null}
            </p>
          ) : (
            <p className="font-mono text-[10px] text-muted-foreground">commits when you click away · Esc keeps the old version</p>
          )}
        </div>
      ) : (
        <>
          {/* The pager leads the greeting: below text of varying length it
              moved out from under the thumb on every page (VT-103). */}
          {count > 1 ? (
            <div className="flex items-center gap-2">
              <SwipePill
                idx={idx}
                count={count}
                onPrev={() => setIdx(Math.max(0, idx - 1))}
                onNext={() => setIdx(Math.min(count - 1, idx + 1))}
                nextDisabled={idx >= count - 1}
                prevTitle="Previous greeting"
                nextTitle="Next greeting"
              />
              <span className="font-mono text-[10px] text-muted-foreground">
                {idx === 0 ? "first message" : `alternate greeting ${idx}`}
              </span>
            </div>
          ) : null}
          {/* Keyed by greeting, so paging starts each one clamped. */}
          <ClampedProse
            key={idx}
            text={applyTemplating(shown, template.char, template.user)}
            length={shown.length}
            canExpand={phase === "done"}
          />
          {phase === "writing" || busy ? <ShimmerLines /> : null}
          {sampleDialogue && phase === "done" ? (
            <div className="flex flex-col gap-1 border-t pt-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
                sample dialogue
              </span>
              <p className="line-clamp-4 whitespace-pre-wrap font-mono text-[11.5px] leading-relaxed text-foreground/75">
                {applyTemplating(sampleDialogue, template.char, template.user)}
              </p>
            </div>
          ) : null}
        </>
      )}
      {notice}
    </SectionShell>
  );
}
