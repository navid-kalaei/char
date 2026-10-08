"use client";

// The queue's three actions (community slice 7b, hi-fi §4) — the ONE client
// island on the moderation surface.
//
// It implements no removal semantics. Each button posts a command to
// `/api/admin/moderation/actions`, which dispatches straight into the 7a engine
// (`moderationDismiss` / `moderationRemove` / `banUser`); the dialog's job is to
// state the blast radius before firing and to report the CascadeAudit that came
// back after. The per-kind "what dies, what survives" copy is the §5 matrix
// read back to the admin, not a second implementation of it.
//
// §4's requirement is that every confirm states its blast radius *with counts*.
// The counts come in as `counts` — one server-side COUNT per line, run by
// `cascadePreview` against the same predicates the executors use. They are a
// preview, not a promise: the authoritative accounting is the CascadeAudit the
// action returns, which is what the success panel prints.

import * as React from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { ApiError, apiSend } from "@/lib/api-client";
import type { CascadeCounts } from "@/lib/community/moderation-queue";
import {
  ModerationResultSchema,
  type ModerationCommand,
  type ModerationResult,
} from "@/lib/community/validators";
import {
  PERSONA_REMOVAL_DEPTHS,
  REPORT_REASONS,
  REPORT_REASON_LABELS,
  TARGET_KIND_LABELS,
  type CommunityTargetKind,
  type PersonaRemovalDepth,
  type ReportReason,
} from "@/lib/community/types";
import { cn } from "@/lib/utils";
import { ADMIN_MODERATION_ACTIONS_API } from "@/lib/api-urls";

/** §4's four line weights: what dies (red ✕), what only gets flagged (amber ⚑),
 *  what merely changes (blue ↻), what survives (muted •). */
type Tone = "remove" | "flag" | "change" | "keep";

interface Line {
  tone: Tone;
  text: React.ReactNode;
}

const GLYPH: Record<Tone, string> = { remove: "✕", flag: "⚑", change: "↻", keep: "•" };
const GLYPH_CLASS: Record<Tone, string> = {
  remove: "text-destructive",
  flag: "text-warning",
  change: "text-primary",
  keep: "text-muted-foreground",
};

function n(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * The §5 matrix as counted confirm copy: what a removal takes with it, and what
 * it only FLAGS. One entry per target kind (a `Record` over the union, so a new
 * kind is a compile error here rather than a dialog that says nothing).
 * `character` is absent on purpose — its cascade is itemised (§4d) rather than
 * listed as prose.
 */
const REMOVAL_BLAST: Record<
  Exclude<CommunityTargetKind, "character">,
  (c: CascadeCounts) => Line[]
> = {
  image: () => [
    {
      tone: "remove",
      text: (
        <>
          Removes <b>1 image</b> — a tombstone replaces it wherever it appeared, and its CDN URL
          is purged.
        </>
      ),
    },
    { tone: "keep", text: "Its reactions and comments are retained but become unreachable." },
    { tone: "keep", text: "Nothing else cascades." },
  ],
  chat: (c) => [
    { tone: "remove", text: <>Removes <b>the story</b> and its message highlights.</> },
    c.flagged > 0
      ? {
          tone: "flag",
          text: (
            <>
              <b>{n(c.flagged, "published fork")}</b> auto-flagged into this queue as “parent
              removed” — <b>not</b> removed.
            </>
          ),
        }
      : { tone: "keep", text: "No published forks — nothing to flag." },
    { tone: "keep", text: "The author keeps their account." },
  ],
  persona: (c) => [
    { tone: "remove", text: <>The persona’s <b>page and avatar</b> die.</> },
    { tone: "change", text: <>Its chip in published stories flattens to a neutral “User”.</> },
    {
      tone: "keep",
      text:
        c.chats > 0
          ? `Scrub + cascade also removes the ${n(c.chats, "story that features", "stories that feature")} it.`
          : "No published story features it.",
    },
  ],
  comment: () => [
    {
      tone: "remove",
      text: "Removes this comment. Its slot and any replies stay; the text is projected out.",
    },
  ],
  bio: () => [
    {
      tone: "remove",
      text: "Clears the bio and its link from the profile. The account and its content stand.",
    },
  ],
  chat_message: (c) => [
    {
      tone: "remove",
      text: (
        <>
          A published message can’t be removed on its own — this removes <b>the story</b> that
          serves it.
        </>
      ),
    },
    c.flagged > 0
      ? {
          tone: "flag",
          text: (
            <>
              <b>{n(c.flagged, "published fork")}</b> of that story auto-flagged — <b>not</b>{" "}
              removed.
            </>
          ),
        }
      : { tone: "keep", text: "No published forks — nothing to flag." },
    {
      tone: "keep",
      text: "The audit entry and the author’s notification keep the message-level target.",
    },
  ],
};

/** §4f: each depth carries its OWN blast radius, so a mis-pick is visible. */
function personaDepthLines(depth: PersonaRemovalDepth, c: CascadeCounts): Line[] {
  return depth === "scrub"
    ? [
        { tone: "remove", text: <>Persona’s <b>avatar & description</b> deleted</> },
        { tone: "change", text: <>Its chip in stories <b>flattens to a neutral “User”</b></> },
        { tone: "keep", text: <><b>Stories stand</b> — nothing else removed</> },
      ]
    : [
        { tone: "remove", text: <>Everything in Scrub only, <b>and</b>:</> },
        {
          tone: "remove",
          text: <><b>Featuring stories removed</b> — {n(c.chats, "story", "stories")}</>,
        },
        {
          tone: "keep",
          text: "Why: the name pervades the transcripts — scrubbing the chip isn’t enough.",
        },
      ];
}

const DEPTH_LABELS: Record<PersonaRemovalDepth, string> = {
  scrub: "Scrub only",
  cascade: "Scrub + cascade",
};

const DEPTH_HINTS: Record<PersonaRemovalDepth, string> = {
  scrub: "avatar / description violation",
  cascade: "name violation",
};

const OUTCOME_COPY: Record<ModerationResult["outcome"], string> = {
  removed: "Removed.",
  dismissed: "Reports dismissed — content stands.",
  banned: "Account banned and signed out; all their public content is tombstoned.",
  // J2: the author got there first. Nothing to remove, reports closed anyway.
  auto_resolved: "Already deleted by its author — reports dismissed, no content changed.",
  held: "Legal hold placed — deletion and erasure are frozen for this account.",
  released: "Legal hold released.",
};

type Pending = "dismiss" | "remove" | "ban";

export function ModerationActions({
  targetKind,
  targetId,
  topReason,
  openReports,
  author,
  counts,
}: {
  targetKind: CommunityTargetKind;
  targetId: string;
  /** Pre-selects the reason the audit entry records. */
  topReason: ReportReason;
  openReports: number;
  author: { userRef: string; label: string; avatarUrl: string | null } | null;
  counts: CascadeCounts;
}) {
  const router = useRouter();
  const [pending, setPending] = React.useState<Pending | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [reason, setReason] = React.useState<ReportReason>(topReason);
  const [depth, setDepth] = React.useState<PersonaRemovalDepth>("scrub");
  const [result, setResult] = React.useState<ModerationResult | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  async function run(command: ModerationCommand) {
    setBusy(true);
    setError(null);
    try {
      const res = await apiSend(
        "POST",
        ADMIN_MODERATION_ACTIONS_API,
        command,
        ModerationResultSchema,
      );
      setResult(res);
      setPending(null);
      // The queue and this page are server-rendered off the same rows the
      // action just changed.
      router.refresh();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "That didn’t go through. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  const noun = TARGET_KIND_LABELS[targetKind];
  const cascadeTotal = counts.images + counts.chats;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <p className="font-mono text-[10.5px] leading-relaxed text-muted-foreground">
          Resolving actions {openReports === 1 ? "the 1 open report" : `all ${openReports} open reports`}
          <br />
          and writes an audit entry.
        </p>
        <div className="ml-auto flex flex-wrap gap-2.5">
          <Button variant="ghost" size="sm" onClick={() => setPending("dismiss")}>
            Dismiss
          </Button>
          <Button variant="outline" size="sm" onClick={() => setPending("remove")}>
            Remove {noun}
          </Button>
          {author ? (
            // Red arrives HERE and nowhere earlier: the ban is the one action on
            // this bar that ends an account.
            <Button
              size="sm"
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => setPending("ban")}
            >
              ⚠ Ban {author.label}
            </Button>
          ) : null}
        </div>
      </div>

      {result ? (
        <div
          role="status"
          className="space-y-1 rounded-lg border border-success/30 bg-success/5 p-3 text-sm"
        >
          <p className="font-medium">{OUTCOME_COPY[result.outcome]}</p>
          <p className="text-xs text-muted-foreground">
            {result.resolvedReports} report{result.resolvedReports === 1 ? "" : "s"} closed
            {result.cascade
              ? ` · ${result.cascade.removed.length} item${result.cascade.removed.length === 1 ? "" : "s"} removed` +
                (result.cascade.scrubbed.length > 0
                  ? ` · ${result.cascade.scrubbed.length} scrubbed`
                  : "") +
                (result.cascade.flagged.length > 0
                  ? ` · ${result.cascade.flagged.length} auto-flagged for individual review`
                  : "") +
                (result.cascade.purgedUrls.length > 0
                  ? ` · ${result.cascade.purgedUrls.length} CDN URL${result.cascade.purgedUrls.length === 1 ? "" : "s"} purged`
                  : "")
              : ""}
          </p>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {/* §4a — the lowest-stakes action, still explicit. Blue primary: nothing
          destructive happens. */}
      <ConfirmDialog
        open={pending === "dismiss"}
        title={`Dismiss ${n(openReports, "report")}?`}
        description={
          <>
            <p className="text-foreground/80">
              The content <b className="text-foreground">stays live</b>. No changes to the {noun}{" "}
              or its author.
            </p>
            <div className="mt-3 flex flex-col gap-1.5 rounded-md border bg-background px-3 py-2.5">
              <KeyLine label="effect">
                Resolves all <b className="text-foreground">{n(openReports, "open report")}</b> as
                “reviewed — no action”
              </KeyLine>
              <KeyLine label="notice">
                Reporters are <b className="text-foreground">not</b> notified
              </KeyLine>
            </div>
          </>
        }
        confirmLabel="Dismiss reports"
        busy={busy}
        onCancel={() => setPending(null)}
        onConfirm={() => void run({ action: "dismiss", targetKind, targetId, reason })}
      >
        <ReasonPicker reason={reason} onChange={setReason} />
      </ConfirmDialog>

      {/* §4b–4d — removal. The character cascade is itemised; everything else
          states its lines. */}
      <ConfirmDialog
        open={pending === "remove"}
        size={targetKind === "character" || targetKind === "persona" ? "lg" : "md"}
        title={
          targetKind === "character"
            ? "Remove this character?"
            : targetKind === "persona"
              ? "Remove this persona"
              : `Remove this ${noun}?`
        }
        description={
          targetKind === "character" ? (
            <CharacterCascade counts={counts} />
          ) : targetKind === "persona" ? (
            <p className="text-foreground/80">
              A persona is stamped into every story it appears in. Pick how deep the removal goes:
            </p>
          ) : (
            <BlastRadius lines={REMOVAL_BLAST[targetKind](counts)} />
          )
        }
        confirmLabel={
          targetKind === "character"
            ? cascadeTotal > 0
              ? `⚠ Remove character + ${cascadeTotal} item${cascadeTotal === 1 ? "" : "s"}`
              : "⚠ Remove character"
            : targetKind === "persona"
              ? `Apply · ${DEPTH_LABELS[depth]}`
              : `Remove ${noun}`
        }
        destructive
        busy={busy}
        onCancel={() => setPending(null)}
        onConfirm={() =>
          void run({
            action: "remove",
            targetKind,
            targetId,
            reason,
            ...(targetKind === "persona" ? { depth } : {}),
          })
        }
      >
        {targetKind === "persona" ? (
          <fieldset className="mb-3 space-y-2.5">
            <legend className="sr-only">How deep does the removal go?</legend>
            {PERSONA_REMOVAL_DEPTHS.map((d) => (
              <label
                key={d}
                className={cn(
                  "block cursor-pointer rounded-11 border p-3 text-sm transition-colors",
                  depth === d ? "border-primary/55 bg-primary/8" : "border-border",
                )}
              >
                <span className="flex items-center gap-2.5">
                  <input
                    type="radio"
                    name="persona-depth"
                    value={d}
                    checked={depth === d}
                    onChange={() => setDepth(d)}
                    className="size-4 accent-primary"
                  />
                  <span className="text-[13.5px] font-bold">{DEPTH_LABELS[d]}</span>
                  <span className="ml-auto rounded-full border border-border bg-card px-2.5 py-0.5 text-[11.5px] text-foreground/85">
                    {DEPTH_HINTS[d]}
                  </span>
                </span>
                <span className="mt-2 block pl-[26px]">
                  <Lines lines={personaDepthLines(d, counts)} />
                </span>
              </label>
            ))}
          </fieldset>
        ) : null}
        <p className="mb-3 font-mono text-[10.5px] leading-relaxed text-muted-foreground">
          Resolves {n(openReports, "report")}
          {targetKind === "character" ? (
            <>
              {" "}
              · author keeps their account · <b className="text-destructive">irreversible</b>
            </>
          ) : (
            " · reason recorded on the audit entry."
          )}
        </p>
        <ReasonPicker reason={reason} onChange={setReason} />
      </ConfirmDialog>

      {/* §4e — the widest blast radius: the account plus everything they
          published, itemised, and what it deliberately does NOT touch. */}
      {author ? (
        <ConfirmDialog
          open={pending === "ban"}
          size="lg"
          title={`Ban ${author.label}?`}
          description={<BanBlastRadius counts={counts} />}
          confirmLabel="⚠ Ban & unpublish"
          destructive
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={() => void run({ action: "ban", userRef: author.userRef, reason })}
        >
          <p className="mb-3 font-mono text-[10.5px] leading-relaxed text-muted-foreground">
            Resolves {n(openReports, "report")} on this item + closes open reports across their
            content.
          </p>
          <ReasonPicker reason={reason} onChange={setReason} />
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

function KeyLine({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <span className="flex items-start gap-2 text-[12.5px] leading-snug text-foreground/80">
      <span className="shrink-0 font-mono text-[10.5px] leading-5 text-muted-foreground">
        {label}
      </span>
      <span>{children}</span>
    </span>
  );
}

function Lines({ lines }: { lines: Line[] }) {
  return (
    <span className="flex flex-col gap-1.5">
      {lines.map((l, i) => (
        <span
          key={i}
          className={cn(
            "flex items-start gap-2 text-[12.5px] leading-snug",
            l.tone === "keep" ? "text-muted-foreground" : "text-foreground/85",
          )}
        >
          <span aria-hidden className={cn("shrink-0", GLYPH_CLASS[l.tone])}>
            {GLYPH[l.tone]}
          </span>
          <span>{l.text}</span>
        </span>
      ))}
    </span>
  );
}

/** §4b/4c's boxed radius: a header, then the counted lines. */
function BlastRadius({ lines }: { lines: Line[] }) {
  return (
    <span className="block overflow-hidden rounded-md border">
      <span className="block border-b bg-sidebar px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.09em] text-muted-foreground">
        Blast radius
      </span>
      <span className="block px-3 py-2.5">
        <Lines lines={lines} />
      </span>
    </span>
  );
}

/**
 * §4d — the heaviest content action gets the fullest accounting: an itemised
 * red "Will be removed" list with counts, separated from the amber
 * "Auto-flagged (not removed)" group.
 */
function CharacterCascade({ counts }: { counts: CascadeCounts }) {
  const rows = [
    { label: "The character itself", count: 1 },
    { label: "Its published images", count: counts.images },
    { label: "Published stories featuring it (+ their highlights)", count: counts.chats },
  ].filter((r) => r.count > 0);
  const total = rows.reduce((sum, r) => sum + r.count, 0);
  return (
    <>
      <p className="text-foreground/80">
        Removing a character removes its published images and the stories that feature it,
        together. Review the full list:
      </p>
      <span className="mt-3 block overflow-hidden rounded-md border border-destructive/35">
        <span className="flex items-center gap-2 border-b border-destructive/25 bg-destructive/15 px-3 py-2">
          <span aria-hidden className="text-xs text-destructive">
            ✕
          </span>
          <span className="text-[10px] font-semibold uppercase tracking-[0.09em] text-destructive">
            Will be removed
          </span>
          <span className="ml-auto inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-destructive px-1.5 text-[10.5px] font-bold text-destructive-foreground tabular-nums">
            {total}
          </span>
        </span>
        <span className="block bg-background">
          {rows.map((r) => (
            <span
              key={r.label}
              className="flex items-center gap-2.5 border-b px-3 py-2 text-[12.5px] last:border-0"
            >
              <span className="flex-1">{r.label}</span>
              <span className="rounded border border-border bg-card px-1.5 py-px font-mono text-[10px] text-muted-foreground">
                {r.count}
              </span>
            </span>
          ))}
        </span>
      </span>
      <span className="mt-2.5 block overflow-hidden rounded-md border border-warning/30">
        <span className="flex items-center gap-2 border-b border-warning/20 bg-warning/8 px-3 py-2">
          <span aria-hidden className="text-xs text-warning">
            ⚑
          </span>
          <span className="text-[10px] font-semibold uppercase tracking-[0.09em] text-warning">
            Auto-flagged (not removed)
          </span>
          <span className="ml-auto inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-warning px-1.5 text-[10.5px] font-bold text-background tabular-nums">
            {counts.flagged}
          </span>
        </span>
        <span className="block bg-background px-3 py-2.5 text-[12.5px] text-foreground/85">
          {counts.flagged > 0 ? (
            <>
              <b>{n(counts.flagged, "published remix", "published remixes")}</b> → queued as
              “parent removed” for individual review
            </>
          ) : (
            <span className="text-muted-foreground">
              No published remixes — nothing to queue for review.
            </span>
          )}
        </span>
      </span>
    </>
  );
}

/** §4e's itemised account radius, counted from what the author has live now. */
function BanBlastRadius({ counts }: { counts: CascadeCounts }) {
  const a = counts.author;
  const tags = a
    ? (
        [
          [a.characters, "character"],
          [a.images, "image"],
          [a.chats, "story", "stories"],
          [a.personas, "persona"],
          [a.comments, "comment"],
        ] as const
      )
        .filter(([count]) => count > 0)
        .map(([count, one, many]) => n(count, one, many))
    : [];
  return (
    <span className="block overflow-hidden rounded-md border border-destructive/35">
      <span className="block border-b border-destructive/25 bg-destructive/15 px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.09em] text-destructive">
        Blast radius
      </span>
      <span className="block bg-background px-3 py-2.5">
        <Lines
          lines={[
            {
              tone: "remove",
              text: (
                <>
                  Account is <b>banned</b> — signed out of every open session, and sign-in is
                  refused.
                </>
              ),
            },
            {
              tone: "remove",
              text:
                tags.length > 0 ? (
                  <>
                    Unpublishes <b>all public content</b> → tombstones:
                    <span className="mt-1 flex flex-wrap gap-1.5">
                      {tags.map((t) => (
                        <span
                          key={t}
                          className="rounded border border-border bg-card px-1.5 py-px font-mono text-[10px] text-muted-foreground"
                        >
                          {t}
                        </span>
                      ))}
                    </span>
                  </>
                ) : (
                  <>
                    Unpublishes <b>all public content</b> — they have none live right now.
                  </>
                ),
            },
            {
              // DESIGN-DEVIATION: the mock's ⚑ line claims a ban auto-flags
              // others' forks & remixes. It does not: flagging is a MODERATION
              // concept (§5 / 7a), and a ban sweeps content as `account`, so
              // derived work is left alone entirely. Stating the truth beats
              // matching the mock on a line about what happens to third parties.
              tone: "keep",
              text: (
                <>
                  Others’ published forks and remixes of their work are <b>not</b> removed or
                  flagged.
                </>
              ),
            },
            {
              tone: "keep",
              text: (
                <>
                  Does <b>not</b> delete their private chats and library — this is a ban, not an
                  account erasure.
                </>
              ),
            },
          ]}
        />
      </span>
    </span>
  );
}

/** The reason recorded on the audit entry AND carried by the author's
 *  `content_removed` notification (§5) — the closed category, never free text. */
function ReasonPicker({
  reason,
  onChange,
}: {
  reason: ReportReason;
  onChange: (r: ReportReason) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">reason</span>
      <select
        value={reason}
        onChange={(e) => onChange(e.target.value as ReportReason)}
        className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1.5 text-base sm:text-sm"
      >
        {REPORT_REASONS.map((r) => (
          <option key={r} value={r}>
            {REPORT_REASON_LABELS[r]}
          </option>
        ))}
      </select>
    </label>
  );
}
