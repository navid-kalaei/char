import { NextResponse } from "next/server";
import { withAdmin } from "@/lib/auth/current-user";
import { resolveUserRef } from "@/lib/auth/user-refs";
import { readJsonBody } from "@/lib/validation";
import {
  banUser,
  moderationDismiss,
  moderationRemove,
  type CascadeAudit,
} from "@/lib/community/removal";
import { ModerationCommandSchema } from "@/lib/community/validators";
import { placeHold, releaseHold } from "@/lib/community/legal-hold";
import { nowMs } from "@/lib/now";
import { assertNever } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The moderation queue's ONE mutation door (community slice 7b, Epic J2).
 *
 * It is a thin dispatcher on purpose: every removal semantic — the §5 cascade
 * matrix, auto-flagging, the audit row, the author's notification, report
 * resolution — lives in `src/lib/community/removal.ts` (slice 7a) and is
 * executed identically whether an admin, an author delete or an account
 * deletion pulls the lever. This route decides *nothing* about what a removal
 * means; it authenticates the caller, validates the command, and reports the
 * blast radius the engine came back with.
 *
 * `withAdmin` — never a hand-rolled `role === "admin"` check — is also where
 * the 2FA gate lives (auth.md §12·4): an un-enrolled admin gets a 403 here, not
 * a moderation power.
 *
 * The acting admin's id comes only from the verified session; the body never
 * carries an actor.
 */
export const POST = withAdmin(async (req, _ctx, adminUserId) => {
  const parsed = await readJsonBody(req, ModerationCommandSchema);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const cmd = parsed.data;

  switch (cmd.action) {
    case "dismiss": {
      const res = await moderationDismiss({
        adminUserId,
        targetKind: cmd.targetKind,
        targetId: cmd.targetId,
        reason: cmd.reason,
      });
      return NextResponse.json({
        ok: true,
        outcome: "dismissed",
        cascade: null,
        resolvedReports: res.resolvedReports.length,
      });
    }

    case "remove": {
      if (cmd.targetKind === "persona" && !cmd.depth) {
        // §5/J3: the persona row is the one the admin must choose the depth of
        // — defaulting it would silently pick "chats stand" or "chats die".
        return NextResponse.json(
          { error: "Pick how deep the persona removal goes." },
          { status: 400 },
        );
      }
      const res = await moderationRemove(
        cmd.targetKind === "persona"
          ? {
              adminUserId,
              reason: cmd.reason,
              targetKind: "persona",
              targetId: cmd.targetId,
              // Checked above; narrowing a union member's optional field.
              depth: cmd.depth ?? "scrub",
            }
          : {
              adminUserId,
              reason: cmd.reason,
              targetKind: cmd.targetKind,
              targetId: cmd.targetId,
            },
      );
      if (!res.ok) {
        if (res.code === "not_found") {
          return NextResponse.json({ error: "That item no longer exists." }, { status: 404 });
        }
        // J2's auto-resolve: the author deleted it before review. There is
        // nothing left to remove, but the reports are still open — close them
        // the same way any other "no action needed" decision does.
        const dismissed = await moderationDismiss({
          adminUserId,
          targetKind: cmd.targetKind,
          targetId: cmd.targetId,
          reason: cmd.reason,
        });
        return NextResponse.json({
          ok: true,
          outcome: "auto_resolved",
          cascade: null,
          resolvedReports: dismissed.resolvedReports.length,
        });
      }
      return NextResponse.json({
        ok: true,
        outcome: "removed",
        cascade: res.cascade satisfies CascadeAudit,
        resolvedReports: res.cascade.resolvedReports.length,
      });
    }

    case "ban": {
      // Better Auth owns identity, so the engine keys on the uuid; the wire
      // carries the ref (§10 A2). An unknown ref is a plain 404, never an
      // oracle for "that account exists but you spelled it wrong".
      const targetUserId = await resolveUserRef(cmd.userRef);
      if (!targetUserId) {
        return NextResponse.json({ error: "That account no longer exists." }, { status: 404 });
      }
      const res = await banUser({ adminUserId, userId: targetUserId, reason: cmd.reason });
      if (!res.ok) {
        return NextResponse.json(
          {
            error:
              res.code === "already_banned"
                ? "That account is already banned."
                : "No such account.",
          },
          { status: res.code === "already_banned" ? 409 : 404 },
        );
      }
      return NextResponse.json({
        ok: true,
        outcome: "banned",
        cascade: res.cascade satisfies CascadeAudit,
        resolvedReports: res.cascade.resolvedReports.length,
      });
    }

    case "hold": {
      // L1. The account is named by ref (§10 A2); an unknown ref is a plain 404.
      // Unlike a ban there is no self-guard: holding your own account destroys
      // nothing and an admin may be the subject of a preservation request.
      const targetUserId = await resolveUserRef(cmd.userRef);
      if (!targetUserId) {
        return NextResponse.json({ error: "That account no longer exists." }, { status: 404 });
      }
      if (cmd.until <= nowMs()) {
        return NextResponse.json({ error: "Pick a hold end date in the future." }, { status: 400 });
      }
      const hold = await placeHold({
        userId: targetUserId,
        placedBy: adminUserId,
        reason: cmd.reason,
        until: cmd.until,
        reference: cmd.reference ?? null,
      });
      return NextResponse.json({
        ok: true,
        outcome: "held",
        cascade: { removed: [], scrubbed: [], flagged: [], purgedUrls: [], resolvedReports: [], hold: { id: hold.id, until: hold.until } } satisfies CascadeAudit,
        resolvedReports: 0,
      });
    }

    case "release_hold": {
      const res = await releaseHold(cmd.holdId, adminUserId);
      if (!res.ok) {
        return NextResponse.json(
          { error: res.code === "already_released" ? "That hold is already released." : "No such hold." },
          { status: res.code === "already_released" ? 409 : 404 },
        );
      }
      return NextResponse.json({
        ok: true,
        outcome: "released",
        cascade: { removed: [], scrubbed: [], flagged: [], purgedUrls: [], resolvedReports: [], hold: { id: res.hold.id, until: res.hold.until } } satisfies CascadeAudit,
        resolvedReports: 0,
      });
    }

    default:
      return assertNever(cmd);
  }
});
