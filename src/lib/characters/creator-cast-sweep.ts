// Ops sweep for `creator_cast_member` (cast-page audit B1/B5/B12): lists the
// members a catalog change or the old seed ceiling stranded, and — with
// `apply` — repairs them through the SAME code paths the product uses:
// `retryBuildSection` (the retry route's call) for a failed portrait, then
// `flipReadyIfSettled` for a draft that satisfies the ready gate. Never a
// hand-rolled section/status write. CLI: scripts/creator-cast-sweep.ts.
import { setTimeout as sleep } from "node:timers/promises";
import { and, eq, gt, inArray, isNotNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import { db, creatorCastMember } from "@/db/index";
import { user } from "@/db/schema/auth";
import {
  flipReadyIfSettled,
  retryBuildSection,
  runDueCreatorBuilds,
} from "@/lib/characters/creator-build";
import {
  buildReadyGateMet,
  buildSectionsSchema,
  type CreatorBuildSections,
  type CreatorBuildStatus,
  type CreatorChargeState,
} from "@/lib/characters/creator-schema";
import { loadImageCatalog } from "@/lib/images/image-catalog";
import { SEED_MAX } from "@/lib/images/render";
import { sweepImageRenderTasks } from "@/lib/images/render-tasks";
import { reportError } from "@/lib/report-error";

export type SweepReason = "retired_model" | "oversize_seed" | "ready_gate";
export type SweepOutcome = "no_action" | "repaired" | "unrepaired" | "would_retry" | "would_flip";
export type SweepRow = {
  shortId: string;
  memberId: string;
  userId: string;
  email: string | null;
  reasons: SweepReason[];
  status: string;
  portrait: string;
  modelId: string | null;
  outcome: SweepOutcome;
  detail: string;
};

const DEFAULT_WAIT_MS = 10 * 60_000;
const DEFAULT_POLL_MS = 2_000;
const SETTLED_PORTRAIT = ["done", "failed"];

/** The sweep's view of one member — read user-scoped, sections zod-parsed. */
type Member = {
  id: string;
  shortId: string;
  status: CreatorBuildStatus;
  sections: CreatorBuildSections;
  portraitModelId: string | null;
  portraitSeed: number | null;
  charge: CreatorChargeState | null;
};

async function readMember(userId: string, memberId: string): Promise<Member | null> {
  const rows = await db
    .select({
      id: creatorCastMember.id,
      shortId: creatorCastMember.shortId,
      status: creatorCastMember.status,
      sections: creatorCastMember.sections,
      portraitModelId: creatorCastMember.portraitModelId,
      portraitSeed: creatorCastMember.portraitSeed,
      charge: creatorCastMember.charge,
    })
    .from(creatorCastMember)
    .where(and(eq(creatorCastMember.userId, userId), eq(creatorCastMember.id, memberId)))
    .limit(1);
  const r = rows[0];
  return r ? { ...r, sections: buildSectionsSchema.parse(r.sections) } : null;
}

/** A null/refunded charge makes a retry RE-RESERVE the build price from the
 *  user's wallet — never an ops decision. The user's own retry stays open. */
function userPaid(m: Member): boolean {
  return m.charge === null || m.charge === "refunded";
}
const USER_PAID_DETAIL = "portrait failed on an unpaid build — left for the user's retry";

function portraitState(m: Member | null): string {
  return m?.sections.portrait?.state ?? "none";
}

function portraitLabel(m: Member | null): string {
  const p = m?.sections.portrait;
  if (!p) return "none";
  return p.state === "failed" && p.error ? `failed (${p.error})` : p.state;
}

export async function runCastSweep(opts: {
  apply: boolean;
  userId?: string;
  waitMs?: number;
  pollMs?: number;
}): Promise<SweepRow[]> {
  const cfg = await loadImageCatalog();
  // An unreadable catalog would classify EVERY frozen model as retired (rule 7).
  if (!cfg) throw new Error("image catalog unreadable — refusing to sweep");
  const enabled = cfg.catalog.filter((m) => m.enabled).map((m) => m.id);

  // Candidates in SQL (the three §6 predicates, the ready gate's text half
  // re-checked in TS on the parsed sections). A full scan of the table is fine
  // for an ops sweep; it never runs on a request path.
  const retired: SQL | undefined = enabled.length
    ? and(isNotNull(creatorCastMember.portraitModelId), notInArray(creatorCastMember.portraitModelId, enabled))
    : isNotNull(creatorCastMember.portraitModelId);
  const population = or(
    retired,
    gt(creatorCastMember.portraitSeed, SEED_MAX),
    and(
      eq(creatorCastMember.status, "draft"),
      inArray(sql<string>`${creatorCastMember.sections}->'portrait'->>'state'`, SETTLED_PORTRAIT),
    ),
  );
  const candidates = await db
    .select({ id: creatorCastMember.id, userId: creatorCastMember.userId, email: user.email })
    .from(creatorCastMember)
    .leftJoin(user, eq(user.id, creatorCastMember.userId))
    .where(opts.userId ? and(eq(creatorCastMember.userId, opts.userId), population) : population)
    .orderBy(creatorCastMember.updatedAt);

  type Work = {
    row: SweepRow;
    member: Member;
    retried: boolean;
    refused: string | null;
    flipped: boolean;
  };
  const work: Work[] = [];
  for (const c of candidates) {
    const m = await readMember(c.userId, c.id);
    if (!m) continue;
    const reasons: SweepReason[] = [];
    const modelId = m.portraitModelId;
    if (modelId !== null && !enabled.includes(modelId)) reasons.push("retired_model");
    if (m.portraitSeed !== null && m.portraitSeed > SEED_MAX) reasons.push("oversize_seed");
    if (m.status === "draft" && buildReadyGateMet(m.sections)) reasons.push("ready_gate");
    if (reasons.length === 0) continue; // a draft with unfinished text — not ours
    work.push({
      member: m,
      retried: false,
      refused: null,
      flipped: false,
      row: {
        shortId: m.shortId,
        memberId: m.id,
        userId: c.userId,
        email: c.email,
        reasons,
        status: m.status,
        portrait: portraitLabel(m),
        modelId,
        outcome: "no_action",
        detail: "",
      },
    });
  }

  if (!opts.apply) {
    for (const w of work) {
      const p = portraitState(w.member);
      const gate = w.row.reasons.includes("ready_gate");
      if (p === "failed" && userPaid(w.member)) {
        w.row.outcome = gate ? "would_flip" : "no_action";
        w.row.detail = USER_PAID_DETAIL + (gate ? "; would flip ready" : "");
      } else if (p === "failed") {
        w.row.outcome = "would_retry";
        w.row.detail = gate ? "would retry portrait, then flip ready" : "would retry portrait";
      } else if (gate) {
        w.row.outcome = "would_flip";
        w.row.detail = "would flip ready";
      } else {
        w.row.detail = p === "done" && w.member.status === "ready" ? "portrait done, no action" : `portrait ${p}, no action`;
      }
    }
    return work.map((w) => w.row);
  }

  // 1. Re-fire every failed portrait through the retry route's own call. Its
  //    refusals (tap brake, wallet soft-check on a refunded build, busy,
  //    no model) are recorded, never bypassed.
  for (const w of work) {
    if (portraitState(w.member) !== "failed") continue;
    if (userPaid(w.member)) {
      w.refused = "user_paid_build";
      continue;
    }
    const r = await retryBuildSection(w.row.userId, w.row.memberId, "portrait");
    if (r.ok) w.retried = true;
    else w.refused = r.code;
  }

  // 2. Wait for the verdicts. The sweep DRIVES both queues itself rather than
  //    depending on a live app worker: `runDueCreatorBuilds` (what the retry
  //    route kicks) leases under a global advisory lock + FOR UPDATE SKIP
  //    LOCKED with a lease window, and `sweepImageRenderTasks` leases the same
  //    way — so running beside the app's workers never double-runs a row. A
  //    first portrait that outlives the pass's wall clock is handed to the
  //    render-task sweeper (the section stays `running`) and lands via
  //    `attachDeliveredBuildPortrait`/`failBuildPortrait`; driving the sweeper
  //    here is what lets that verdict arrive without the app. Note: the build
  //    drain is fleet-wide (like the route's kick) — it may run another user's
  //    due build, which is exactly what the app worker would do anyway.
  const waitMs = opts.waitMs ?? DEFAULT_WAIT_MS;
  const pollMs = opts.pollMs ?? DEFAULT_POLL_MS;
  const deadline = Date.now() + waitMs;
  const retried = work.filter((w) => w.retried);
  for (;;) {
    let open = false;
    for (const w of retried) {
      const m = await readMember(w.row.userId, w.row.memberId);
      if (m) w.member = m;
      const p = portraitState(w.member);
      if (p === "pending" || p === "running") open = true;
    }
    if (!open || Date.now() >= deadline) break;
    try {
      await runDueCreatorBuilds();
      await sweepImageRenderTasks();
    } catch (err) {
      // Loud on the console too: under plain node (the ops CLI) Sentry is not
      // initialised, so reportError alone is silent and a drive that throws on
      // every tick would read as ten minutes of "timed out waiting".
      console.error("[cast-sweep] drive failed:", err);
      reportError("creator.cast-sweep/drive", err);
    }
    await sleep(pollMs);
  }

  // 3. The ready gate, from the row: a draft whose portrait is settled either
  //    way becomes ready (portrait left failed if the retry did not land).
  for (const w of work) {
    if (w.row.reasons.includes("ready_gate")) {
      const before = await readMember(w.row.userId, w.row.memberId);
      if (before?.status === "draft") {
        w.flipped = await flipReadyIfSettled(w.row.userId, w.row.memberId);
      }
    }
    const m = await readMember(w.row.userId, w.row.memberId);
    if (m) w.member = m;
  }

  for (const w of work) {
    const m = w.member;
    const p = portraitState(m);
    w.row.status = m.status;
    w.row.portrait = portraitLabel(m);
    w.row.modelId = m.portraitModelId;
    const onlyGate = w.row.reasons.length === 1 && w.row.reasons[0] === "ready_gate";
    // A gate-only row is repaired once it is ready, whoever flipped it: a retried
    // portrait that fails again lets the build pass itself run the gate.
    const fixed = m.status === "ready" && (p === "done" || onlyGate);
    const parts: string[] = [];
    if (w.refused) parts.push(`retry refused: ${w.refused}`);
    if (w.retried) parts.push(`retried → ${w.row.portrait}`);
    if (w.flipped) parts.push(p === "done" ? "flipped ready" : "flipped ready, portrait left failed");
    else if (onlyGate && w.retried && m.status === "ready" && p !== "done") parts.push("ready, portrait left failed");
    if (w.retried && (p === "pending" || p === "running")) parts.push("timed out waiting");
    // Nothing the sweep may do is NOT a failed repair: same verdict as the
    // read-only run gives this row (they used to disagree, so every --apply
    // exited 1 forever on an unpaid build or a draft with a failed TEXT section).
    const userPaidSkip = w.refused === "user_paid_build";
    if (!w.retried && !w.flipped && (!w.refused || userPaidSkip)) {
      w.row.outcome = "no_action";
      w.row.detail = userPaidSkip ? USER_PAID_DETAIL : `portrait ${p}, no action`;
      continue;
    }
    w.row.outcome = fixed ? "repaired" : "unrepaired";
    w.row.detail = parts.join("; ");
  }
  return work.map((w) => w.row);
}
