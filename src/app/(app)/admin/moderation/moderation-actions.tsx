"use client";

// The queue's three actions (community slice 7b, wireframe §4) — the ONE client
// island on the moderation surface.
//
// It implements no removal semantics. Each button posts a command to
// `/api/admin/moderation`, which dispatches straight into the 7a engine
// (`moderationDismiss` / `moderationRemove` / `banUser`); the dialog's job is to
// state the blast radius before firing and to report the CascadeAudit that came
// back after. The per-kind "what dies, what survives" copy is the §5 matrix
// read back to the admin, not a second implementation of it.

import * as React from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { ApiError, apiSend } from "@/lib/api-client";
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

/**
 * The §5 matrix as confirm copy: what a removal takes with it, and what it
 * only FLAGS. One entry per target kind (a `Record` over the union, so a new
 * kind is a compile error here rather than a dialog that says nothing).
 */
const REMOVAL_BLAST: Record<CommunityTargetKind, string[]> = {
  image: [
    "Removes this image — a tombstone replaces it wherever it appeared, and its CDN URL is purged.",
    "Its reactions and comments are retained but become unreachable.",
    "Nothing else cascades.",
  ],
  chat: [
    "Removes the story and its message highlights.",
    "Published forks are auto-flagged into this queue as “parent removed” — not removed.",
    "The author keeps their account.",
  ],
  character: [
    "Removes the character, its published images, and the published stories featuring it — together.",
    "Published remixes are auto-flagged into this queue — not removed.",
    "The author keeps their account.",
  ],
  persona: [
    "The persona page dies and its chip in published stories flattens to a neutral “User”.",
    "Scrub + cascade also removes the stories that feature it.",
  ],
  comment: ["Removes this comment. Its slot and any replies stay; the text is projected out."],
  bio: ["Clears the bio and its link from the profile. The account and its content stand."],
  chat_message: [
    "A published message can’t be removed on its own — this removes the story that serves it.",
    "Published forks of that story are auto-flagged, not removed.",
    "The audit entry and the author’s notification keep the message-level target.",
  ],
};

const DEPTH_LABELS: Record<PersonaRemovalDepth, string> = {
  scrub: "Scrub only — avatar/description violation; featuring stories stand",
  cascade: "Scrub + cascade — name violation; featuring stories are removed too",
};

const OUTCOME_COPY: Record<ModerationResult["outcome"], string> = {
  removed: "Removed.",
  dismissed: "Reports dismissed — content stands.",
  banned: "Account banned and signed out; all their public content is tombstoned.",
  // J2: the author got there first. Nothing to remove, reports closed anyway.
  auto_resolved: "Already deleted by its author — reports dismissed, no content changed.",
};

type Pending = "dismiss" | "remove" | "ban";

export function ModerationActions({
  targetKind,
  targetId,
  topReason,
  openReports,
  author,
}: {
  targetKind: CommunityTargetKind;
  targetId: string;
  /** Pre-selects the reason the audit entry records. */
  topReason: ReportReason;
  openReports: number;
  author: { userId: string; label: string } | null;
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
        "/api/admin/moderation",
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

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => setPending("dismiss")}>
          Dismiss
        </Button>
        <Button variant="outline" size="sm" onClick={() => setPending("remove")}>
          Remove {noun}
        </Button>
        {author ? (
          <Button
            variant="outline"
            size="sm"
            className="border-destructive/40 text-destructive hover:bg-destructive/10"
            onClick={() => setPending("ban")}
          >
            ⚠ Ban {author.label}
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">
        Any choice resolves the {openReports} open report{openReports === 1 ? "" : "s"} on this
        item and writes an audit entry.
      </p>

      {result ? (
        <div
          role="status"
          className="space-y-1 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 text-sm"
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

      <ConfirmDialog
        open={pending === "dismiss"}
        title={`Dismiss ${openReports} report${openReports === 1 ? "" : "s"}?`}
        description={
          <>
            The content <strong>stays live</strong>. Nothing about the {noun} or its author
            changes, and reporters are not notified.
          </>
        }
        confirmLabel="Dismiss reports"
        busy={busy}
        onCancel={() => setPending(null)}
        onConfirm={() => void run({ action: "dismiss", targetKind, targetId, reason })}
      >
        <ReasonPicker reason={reason} onChange={setReason} />
      </ConfirmDialog>

      <ConfirmDialog
        open={pending === "remove"}
        title={`Remove this ${noun}?`}
        description={<BlastRadius lines={REMOVAL_BLAST[targetKind]} />}
        confirmLabel={`Remove ${noun}`}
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
          <fieldset className="mb-3 space-y-1.5">
            <legend className="mb-1 text-xs font-medium text-muted-foreground">
              How deep does it go?
            </legend>
            {PERSONA_REMOVAL_DEPTHS.map((d) => (
              <label
                key={d}
                className={cn(
                  "flex cursor-pointer items-start gap-2 rounded-md border p-2 text-sm",
                  depth === d && "border-primary bg-primary/5",
                )}
              >
                <input
                  type="radio"
                  name="persona-depth"
                  value={d}
                  checked={depth === d}
                  onChange={() => setDepth(d)}
                  className="mt-1"
                />
                <span>{DEPTH_LABELS[d]}</span>
              </label>
            ))}
          </fieldset>
        ) : null}
        <ReasonPicker reason={reason} onChange={setReason} />
      </ConfirmDialog>

      {author ? (
        <ConfirmDialog
          open={pending === "ban"}
          title={`Ban ${author.label}?`}
          description={
            <BlastRadius
              lines={[
                "The account is locked immediately — signed out of every open session, and sign-in is refused.",
                "All of their public content is unpublished into tombstones (characters, stories, personas, images, comments).",
                "Others’ published forks and remixes of their work are NOT removed.",
                "Their private chats and library are not deleted — this is a ban, not an account erasure.",
              ]}
            />
          }
          confirmLabel="⚠ Ban & unpublish"
          destructive
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={() => void run({ action: "ban", userId: author.userId, reason })}
        >
          <ReasonPicker reason={reason} onChange={setReason} />
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

function BlastRadius({ lines }: { lines: string[] }) {
  return (
    <span className="block space-y-1">
      <span className="block text-xs font-medium uppercase tracking-wide text-muted-foreground">
        Blast radius
      </span>
      <ul className="list-disc space-y-1 pl-4 text-sm">
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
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
    <label className="mb-3 block text-sm">
      <span className="mb-1 block text-xs font-medium text-muted-foreground">
        Reason (recorded on the audit entry)
      </span>
      <select
        value={reason}
        onChange={(e) => onChange(e.target.value as ReportReason)}
        className="w-full rounded-md border bg-background px-2 py-1.5 text-sm"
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
