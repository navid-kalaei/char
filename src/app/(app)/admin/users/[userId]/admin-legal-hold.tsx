"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ApiError, apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { StatusBadge } from "@/components/ui/status-badge";
import { ADMIN_MODERATION_ACTIONS_API } from "@/lib/api-urls";
import {
  LEGAL_HOLD_REASONS,
  LEGAL_HOLD_REASON_LABELS,
  type LegalHoldReason,
} from "@/lib/community/types";
import { LEGAL_HOLD_REFERENCE_MAX } from "@/lib/community/validators";

/** One hold, projected server-side to exactly what this block renders. */
export interface HoldView {
  id: string;
  reason: LegalHoldReason;
  reference: string | null;
  placedBy: string;
  placedAt: string;
  until: string;
  releasedAt: string | null;
  imageHash: string | null;
  active: boolean;
  sessionsPreserved: number;
}

/** Date presets, computed on the server (the client never reads the clock). */
export interface HoldPresets {
  /** yyyy-mm-dd, today + the US (§ 2258A) period. */
  us: string;
  /** yyyy-mm-dd, today + the Canadian (MRA) period. */
  ca: string;
  /** yyyy-mm-dd, tomorrow — the earliest end the server accepts. */
  min: string;
  usDays: number;
  caDays: number;
}

/** End of the chosen day, UTC — the hold covers the whole date the admin picked. */
function untilMs(date: string): number {
  return Date.parse(`${date}T23:59:59.999Z`);
}

/**
 * L1 — place and release legal holds on one account (legal-hold.ts). A hold
 * freezes deletion and erasure for the account until it is released or ends.
 * Everything posts to the moderation queue's one mutation door.
 */
export function AdminLegalHold({
  userRef,
  holds,
  presets,
}: {
  userRef: string;
  holds: HoldView[];
  presets: HoldPresets;
}) {
  const router = useRouter();
  const [reason, setReason] = useState<LegalHoldReason>("csam_report");
  const [until, setUntil] = useState(presets.us);
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [placeError, setPlaceError] = useState<string | null>(null);
  const [releasing, setReleasing] = useState<HoldView | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);

  const active = holds.filter((h) => h.active);
  const past = holds.filter((h) => !h.active);

  async function place() {
    setPlaceError(null);
    if (!until || !(until >= presets.min)) {
      setPlaceError("Pick an end date after today.");
      return;
    }
    setBusy(true);
    try {
      await apiSend("POST", ADMIN_MODERATION_ACTIONS_API, {
        action: "hold",
        userRef,
        reason,
        until: untilMs(until),
        reference: reference.trim() || undefined,
      });
      setReference("");
      router.refresh();
    } catch (err) {
      setPlaceError(err instanceof ApiError ? err.message : "Couldn't reach the server — try again.");
    } finally {
      setBusy(false);
    }
  }

  async function release() {
    if (!releasing) return;
    setReleaseError(null);
    setBusy(true);
    try {
      await apiSend("POST", ADMIN_MODERATION_ACTIONS_API, { action: "release_hold", holdId: releasing.id });
      setReleasing(null);
      router.refresh();
    } catch (err) {
      setReleaseError(err instanceof ApiError ? err.message : "Couldn't reach the server — try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-xl border p-4" aria-labelledby="legal-hold-title">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 id="legal-hold-title" className="text-sm font-medium">
          Legal hold
        </h3>
        {active.length > 0 ? (
          <StatusBadge variant="error">on hold</StatusBadge>
        ) : (
          <StatusBadge variant="info">none active</StatusBadge>
        )}
      </div>
      <p className="mb-4 text-sm text-muted-foreground">
        While a hold is active this account can’t delete itself, its images, characters, personas or chat history,
        and the retention sweeps skip it. Bans still work; the sessions a ban signs out are copied into the hold
        first.
      </p>

      {active.length > 0 && (
        <ul className="mb-4 space-y-2">
          {active.map((h) => (
            <li key={h.id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border bg-muted/20 p-3">
              <HoldSummary hold={h} />
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setReleaseError(null);
                  setReleasing(h);
                }}
              >
                Release…
              </Button>
            </li>
          ))}
        </ul>
      )}

      <form
        className="grid gap-3 sm:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          void place();
        }}
      >
        <label className="block text-sm" htmlFor="hold-reason">
          <span className="mb-1 block text-foreground">Reason</span>
          <select
            id="hold-reason"
            name="hold-reason"
            autoComplete="off"
            value={reason}
            onChange={(e) => {
              const next = LEGAL_HOLD_REASONS.find((r) => r === e.target.value);
              if (next) setReason(next);
            }}
            className="w-full rounded-md border bg-background px-3 py-2 text-base text-foreground sm:text-sm"
          >
            {LEGAL_HOLD_REASONS.map((r) => (
              <option key={r} value={r}>
                {LEGAL_HOLD_REASON_LABELS[r]}
              </option>
            ))}
          </select>
        </label>
        <div className="text-sm">
          <label htmlFor="hold-until" className="mb-1 block text-foreground">
            Hold until (UTC)
          </label>
          <input
            id="hold-until"
            name="hold-until"
            type="date"
            autoComplete="off"
            min={presets.min}
            value={until}
            onChange={(e) => setUntil(e.target.value)}
            className="w-full rounded-md border bg-background px-3 py-2 text-base sm:text-sm"
          />
          <div className="mt-1 flex gap-3 text-xs">
            <button type="button" className="rounded-sm text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setUntil(presets.us)}>
              US · {presets.usDays} days
            </button>
            <button type="button" className="rounded-sm text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setUntil(presets.ca)}>
              Canada · {presets.caDays} days
            </button>
          </div>
        </div>
        <label className="block text-sm" htmlFor="hold-reference">
          <span className="mb-1 block text-foreground">Report number (optional)</span>
          <input
            id="hold-reference"
            name="hold-reference"
            type="text"
            autoComplete="off"
            spellCheck={false}
            maxLength={LEGAL_HOLD_REFERENCE_MAX}
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="CyberTipline / Cybertip.ca #…"
            className="w-full rounded-md border bg-background px-3 py-2 text-base sm:text-sm"
          />
        </label>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-3">
          <Button type="submit" size="sm" disabled={busy}>
            {busy && !releasing ? "Placing…" : "Place hold"}
          </Button>
          {placeError && (
            <p className="text-sm text-destructive" role="alert">
              {placeError}
            </p>
          )}
        </div>
      </form>

      {past.length > 0 && (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer text-muted-foreground">Past holds ({past.length})</summary>
          <ul className="mt-2 space-y-2">
            {past.map((h) => (
              <li key={h.id} className="rounded-lg border p-3">
                <HoldSummary hold={h} />
              </li>
            ))}
          </ul>
        </details>
      )}

      <ConfirmDialog
        open={releasing !== null}
        title="Release this legal hold?"
        destructive
        busy={busy}
        confirmLabel="Release hold"
        onCancel={() => {
          if (busy) return;
          setReleasing(null);
          setReleaseError(null);
        }}
        onConfirm={() => void release()}
        description="Deletion and the retention sweeps resume for this account. Only release once the preservation period has ended or the request is withdrawn."
      >
        {releaseError && (
          <p className="text-sm text-destructive" role="alert">
            {releaseError}
          </p>
        )}
      </ConfirmDialog>
    </section>
  );
}

function HoldSummary({ hold }: { hold: HoldView }) {
  return (
    <dl className="grid min-w-0 grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
      <dt className="text-muted-foreground">Reason</dt>
      <dd>{LEGAL_HOLD_REASON_LABELS[hold.reason]}</dd>
      <dt className="text-muted-foreground">Until (UTC)</dt>
      <dd className="tabular-nums">{hold.until}</dd>
      <dt className="text-muted-foreground">Placed</dt>
      <dd className="tabular-nums">
        {hold.placedAt} · by <span className="break-all">{hold.placedBy}</span>
      </dd>
      {hold.reference && (
        <>
          <dt className="text-muted-foreground">Reference</dt>
          <dd className="break-all">{hold.reference}</dd>
        </>
      )}
      {hold.imageHash && (
        <>
          <dt className="text-muted-foreground">Image only</dt>
          <dd className="break-all font-mono text-xs">{hold.imageHash}</dd>
        </>
      )}
      <dt className="text-muted-foreground">Sessions kept</dt>
      <dd className="tabular-nums">{hold.sessionsPreserved}</dd>
      {hold.releasedAt && (
        <>
          <dt className="text-muted-foreground">Released</dt>
          <dd className="tabular-nums">{hold.releasedAt}</dd>
        </>
      )}
    </dl>
  );
}
