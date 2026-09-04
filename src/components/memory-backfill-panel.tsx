"use client";

import { useCallback, useEffect, useState } from "react";
import { History, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { BackfillEstimate } from "@/lib/memory/memory-backfill";
import type { MemoryJobView } from "@/lib/memory/memory-jobs";
import { chatMemoryBackfillApi } from "@/lib/api-urls";

// "Build memory from this history" — shown only on a chat that HAS unprocessed
// history (i.e. an imported one). An imported chat deliberately lands with its metered
// memory pointers at the end, so bringing a year of roleplay across doesn't silently
// run a thousand messages through the summariser and extractor and bill for it. This
// is where the user says "actually, do that" — with the number in front of them first.

// The route returns the server types verbatim — alias rather than re-type, so the
// `kind`/`status` unions can't drift from MemoryJobKind/MemoryJobStatus.
type JobView = MemoryJobView;

interface Payload {
  estimate: BackfillEstimate;
  jobs: JobView[];
}

/** How often the progress readout re-reads the pointer while a build is live. The
 *  worker commits a chunk every few seconds; anything much faster is wasted GETs. */
const LIVE_POLL_MS = 5_000;

function formatCost(usd: number): string {
  // Sub-cent estimates are the norm for a cheap extraction model; "$0.00" would read
  // as free, which is a lie. Show the smallest honest figure instead.
  if (usd > 0 && usd < 0.01) return "less than $0.01";
  return `about $${usd.toFixed(2)}`;
}

export function MemoryBackfillPanel({ chatRef, refreshKey }: { chatRef: string; refreshKey: number }) {
  const [data, setData] = useState<Payload | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = chatMemoryBackfillApi(chatRef);

  const load = useCallback(async () => {
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) return; // a failure here just hides an optional affordance
      setData((await res.json()) as Payload);
    } catch {
      /* non-critical */
    }
  }, [url]);

  // Fetch the quote when the drawer mounts (and whenever the drawer's key bumps).
  // load() flips state as the fetch resolves, which is the intended data-fetch sync —
  // not a derived-state cascade. (Same accepted exception as memory-drawer.tsx:122.)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, refreshKey]);

  // `resume` re-enqueues WITHOUT the rollback+rewind — the retry after a parked
  // failure, continuing from the pointer and billing only the remainder.
  async function start(resume = false) {
    setBusy(true);
    setError(null);
    try {
      // `resume` is a BODY field (§10 A6 — a flag that changes what the
      // mutation does is payload; the route never reads the query). And the
      // body must EXIST: readJsonBody 400s a bodyless POST, so the old
      // `?resume=1`-with-no-body form failed every press of both buttons.
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resume }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setError(body.error ?? "Couldn’t start the memory build.");
        return;
      }
      setConfirming(false);
      await load();
    } catch {
      setError("Couldn’t start the memory build.");
    } finally {
      setBusy(false);
    }
  }

  // Judge state by the LATEST backfill job only (readJobsForChat is ordered
  // oldest→newest). A rebuild leaves the older rows behind, and matching ANY
  // failed row kept a long-since-recovered chat showing "Memory build stopped".
  const latest = data?.jobs.filter((j) => j.kind === "memory_backfill").at(-1);
  const live = latest && (latest.status === "queued" || latest.status === "running") ? latest : undefined;
  const failed = latest?.status === "failed" ? latest : undefined;
  const isLive = live !== undefined;

  // While a build is live, keep re-reading the pointer — without this the readout
  // froze at whatever it was when the drawer opened ("0 of 237" for a whole build).
  // The interval is torn down on unmount / when the job leaves the live state.
  useEffect(() => {
    if (!isLive) return;
    const timer = setInterval(() => void load(), LIVE_POLL_MS);
    return () => clearInterval(timer);
  }, [isLive, load]);

  if (!data) return null;

  const { estimate } = data;

  // In progress — the work is queued, so this survives a reload and a server restart.
  if (live) {
    // The extraction pointer IS the progress cursor (see memory-jobs.ts), so this is
    // real progress, not a spinner guess.
    const done = estimate.extractedThrough;
    return (
      <div
        role="status"
        className="flex items-start gap-2 rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground"
      >
        <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" aria-hidden />
        <p>
          <span className="font-medium text-foreground">Building memory from this history…</span>
          <br />
          {done} of {estimate.messageCount} messages processed. This runs in the background — you can keep chatting.
        </p>
      </div>
    );
  }

  if (failed) {
    return (
      <div
        role="alert"
        className="flex flex-col gap-1.5 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
      >
        <div className="flex items-start gap-2">
          <History className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>
            <span className="font-medium">Memory build stopped.</span>
            <br />
            {failed.lastError ?? "It kept failing."} Nothing was lost — everything read so far is kept.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void start(true)}
          className="w-full"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <History className="h-4 w-4" aria-hidden />}
          Resume build
        </Button>
        {error ? (
          <p className="text-xs" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  // Nothing to offer: a natively-created chat (its memory builds as you chat), or an
  // imported one whose memory has already been built.
  if (!estimate.needsBuild) return null;

  return (
    <>
      <div className="flex flex-col gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
        <p className="text-xs text-amber-700 dark:text-amber-300">
          <span className="font-medium">This chat’s history isn’t in memory yet.</span>{" "}
          {estimate.unprocessed} imported message{estimate.unprocessed === 1 ? "" : "s"} haven’t been read by the
          memory system — so the character won’t remember them once they scroll out of context.
        </p>
        <Button type="button" variant="outline" size="sm" onClick={() => setConfirming(true)} className="w-full">
          <History className="h-4 w-4" aria-hidden />
          Build memory from this history
        </Button>
        {error ? (
          <p className="text-xs text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </div>

      <ConfirmDialog
        open={confirming}
        title="Build memory from this history?"
        description={
          estimate.priceKnown && estimate.estimatedCostUsd !== null
            ? `This reads all ${estimate.unprocessed} imported messages and costs ${formatCost(
                estimate.estimatedCostUsd
              )} — an estimate, charged to your balance as it runs.`
            : `This reads all ${estimate.unprocessed} imported messages. It runs on your own provider key, so it's billed by your provider, not by us.`
        }
        confirmLabel="Build memory"
        busy={busy}
        onConfirm={() => void start()}
        onCancel={() => setConfirming(false)}
      >
        <p className="text-xs text-muted-foreground">
          It runs in the background in small batches — you can keep chatting while it works.
        </p>
      </ConfirmDialog>
    </>
  );
}
