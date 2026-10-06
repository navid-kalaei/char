"use client";

// The Build sheet's Identity block (§03 header): name · age · pronouns, the
// italic hook, and the tag pills with a dashed "＋ tag". View is typography,
// not a form; ✎ (or the ＋ tag pill) flips the whole block to inputs, and
// focus leaving the block commits — the same blur contract as prose cards.

import { useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { CharacterCardInputRaw } from "@/lib/characters/character-card";
import { PLACEHOLDER_CHARACTER_NAME, type CreatorChargeState } from "@/lib/characters/creator-schema";
import { TagChipEditor } from "@/app/(app)/characters/tag-chips";
import { phaseOf, SectionChrome, SectionFailed, ShimmerLines } from "./build-section-card";
import type { SaveOutcome } from "./use-build-sheet";

interface IdentityDraft {
  name: string;
  age: string;
  pronouns: string;
  hook: string;
  tags: string[];
}

export function BuildIdentityBlock({
  state,
  name,
  age,
  pronouns,
  hook,
  tags,
  canEdit,
  charge,
  busy,
  hasStash,
  notice,
  media,
  onCommit,
  onReroll,
  onRetry,
  onRestore,
}: {
  state: string | undefined;
  name: string;
  age: string;
  pronouns: string;
  hook: string;
  tags: string[];
  canEdit: boolean;
  /** Decides the retry's cost sentence (free vs re-reserves). */
  charge: CreatorChargeState | null;
  busy: boolean;
  hasStash: boolean;
  notice?: React.ReactNode;
  /** §07: the compact portrait shown beside the name on a phone only. */
  media?: React.ReactNode;
  onCommit: (patch: Partial<CharacterCardInputRaw>) => Promise<SaveOutcome>;
  onReroll: () => void;
  onRetry: () => void;
  onRestore: () => void;
}) {
  const phase = phaseOf(state);
  const [draft, setDraft] = useState<IdentityDraft | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  const committing = useRef(false);

  function beginEdit() {
    setDraft({ name, age, pronouns, hook, tags });
    setIssue(null);
  }

  async function commit(d: IdentityDraft) {
    if (committing.current) return;
    const sameTags =
      d.tags.length === tags.length && d.tags.every((t, i) => t === tags[i]);
    const unchanged =
      d.name === name &&
      d.age === age &&
      d.pronouns === pronouns &&
      d.hook === hook &&
      sameTags;
    if (unchanged || !d.name.trim()) {
      // An empty name can't save (the card boundary rejects it) — treat it as
      // a cancel rather than trapping the user in a failing editor.
      setDraft(null);
      setIssue(null);
      return;
    }
    committing.current = true;
    let out: Awaited<ReturnType<typeof onCommit>>;
    try {
      out = await onCommit({
        name: d.name.trim(),
        tags: d.tags,
        identity: { age: d.age.trim(), pronouns: d.pronouns.trim(), hook: d.hook.trim() },
      });
    } finally {
      // A throwing save must not lock every later commit out.
      committing.current = false;
    }
    if (out.ok) {
      setDraft(null);
      setIssue(null);
    } else {
      setIssue(out.message);
    }
  }

  if (phase === "failed") {
    return (
      <div className="group flex flex-col gap-2">
        <SectionChrome
          title="Identity"
          phase={phase}
          busy={busy}
          canEdit={false}
          hasRestore={false}
          onReroll={onReroll}
          onRestore={onRestore}
        />
        <SectionFailed section="identity" charge={charge} onRetry={onRetry} busy={busy} />
        {notice}
      </div>
    );
  }

  // An as-written build is BORN as the placeholder name; headlining it while
  // Identity writes reads as "it created some character called New character".
  // The shimmer is the honest state until the stage lands a real name.
  const unnamed = !name || name === PLACEHOLDER_CHARACTER_NAME;
  if (phase === "queued" || (phase === "writing" && unnamed)) {
    return (
      <div className="flex flex-col gap-2" aria-label="identity writing">
        <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
          Identity{phase === "writing" ? <span className="ml-1.5 normal-case tracking-normal text-warning">· writing…</span> : null}
        </span>
        <span className="h-7 w-56 animate-pulse rounded bg-muted-foreground/20 motion-reduce:animate-none" />
        <ShimmerLines />
      </div>
    );
  }

  if (draft) {
    return (
      <div
        className="flex flex-col gap-2.5 rounded-[11px] border bg-card p-3.5"
        onBlur={(e) => {
          // Commit only when focus leaves the WHOLE block — hopping between
          // the name and age inputs must not save five times.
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
        <div className="flex flex-wrap items-center gap-2">
          <Input
            autoFocus
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            aria-label="Name"
            autoCapitalize="words"
            placeholder="Name"
            className="h-9 w-52 text-[15px] font-bold"
          />
          <Input
            value={draft.age}
            onChange={(e) => setDraft({ ...draft, age: e.target.value })}
            aria-label="Age"
            placeholder="age"
            className="h-9 w-20 text-[12px]"
          />
          <Input
            value={draft.pronouns}
            onChange={(e) => setDraft({ ...draft, pronouns: e.target.value })}
            aria-label="Pronouns"
            autoCapitalize="none"
            placeholder="pronouns"
            className="h-9 w-24 text-[12px]"
          />
        </div>
        <Input
          value={draft.hook}
          onChange={(e) => setDraft({ ...draft, hook: e.target.value })}
          aria-label="Hook"
          placeholder="the you ↔ character angle"
          className="h-9 text-[12.5px] italic"
        />
        <TagChipEditor tags={draft.tags} onChange={(next) => setDraft({ ...draft, tags: next })} compact />
        {issue ? (
          <p role="alert" className="text-[11px] text-warning">
            {issue}
          </p>
        ) : (
          <p className="font-mono text-[10px] text-muted-foreground">commits when you click away · Esc cancels</p>
        )}
        {notice}
      </div>
    );
  }

  return (
    <div className="group flex flex-col gap-1.5">
      <SectionChrome
        title="Identity"
        phase={phase}
        busy={busy}
        canEdit={canEdit}
        hasRestore={hasStash}
        onEdit={beginEdit}
        onReroll={onReroll}
        onRestore={onRestore}
      />
      {/* §07 mobile: the portrait rides BESIDE the name (the right rail is gone
          below `md`, so without this the first thing on a phone is a wall of
          text). `media` is null on desktop — the rail owns the portrait there. */}
      <div className="flex flex-row items-start gap-3.5">
        {media ? <div className="w-[86px] flex-none md:hidden">{media}</div> : null}
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h1 className="text-[26px] font-bold leading-tight tracking-tight">
            {name}
            {age || pronouns ? " " : null}
            {age || pronouns ? (
              <span className="ml-2 align-middle text-sm font-normal text-muted-foreground">
                {[age, pronouns].filter(Boolean).join(" · ")}
              </span>
            ) : null}
          </h1>
          {hook ? <p className="text-sm italic text-muted-foreground">{hook}</p> : null}
        </div>
      </div>
      <div className={cn("flex flex-wrap items-center gap-1.5", tags.length || canEdit ? "pt-1" : "")}>
        {tags.map((tag) => (
          <span
            key={tag}
            className="rounded-full border bg-card px-2.5 py-0.5 font-mono text-[10px] text-muted-foreground"
          >
            {tag}
          </span>
        ))}
        {canEdit ? (
          <button
            type="button"
            onClick={beginEdit}
            className="rounded-full border border-dashed px-2.5 py-0.5 font-mono text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground touch-zone"
          >
            ＋ tag
          </button>
        ) : null}
      </div>
      {busy ? <ShimmerLines /> : null}
      {notice}
    </div>
  );
}
