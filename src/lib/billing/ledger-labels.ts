// Human labels for wallet-ledger entries — ONE map for the user billing page
// AND the admin billing page (the admin had labels, the user page showed raw
// kinds; two lists would drift). Pure and client-safe, like payment-providers.
//
// Promo entries are NOT a ledger kind: a grant is (kind=credit, source=promo)
// and a reversal is (kind=adjustment, source=promo), discriminated by
// meta.kind — see billing-reserve-and-reasoning.md "The promo ledger contract".
// So the label keys off (source, meta.kind) first and falls back to kind.

import { PROMO_SOURCE } from "@/lib/billing/margin-sql";
import type { PromoGrantKind } from "@/lib/billing/promo/promo-config";
import { CHARACTER_UNLOCK_REFUND_SOURCE } from "@/lib/community/character-pricing";

const KIND_LABEL: Record<string, string> = {
  credit: "Top-up",
  debit: "Inference",
  refund: "Refund",
  chargeback: "Chargeback",
  adjustment: "Adjustment",
};

/** meta.kind values the promo engine writes (grants + reversals). Exhaustive
 *  over grant kinds: a new campaign kind is a compile error here. */
const PROMO_META_KIND_LABEL: Record<PromoGrantKind | "promo_expiry" | "promo_clawback", string> = {
  promo_code: "Promo code",
  topup_bonus: "Top-up bonus",
  studio_first_free: "Free first image",
  signup_grant: "Welcome credit",
  promo_expiry: "Promo credit expired",
  promo_clawback: "Promo credit reversed",
};

/** Non-promo debits whose meta.kind names a product, not a model call — the
 *  billing page should say what was bought, not "Inference". */
const DEBIT_META_KIND_LABEL: Record<string, string> = {
  chat: "Chat reply",
  image_generation: "Image",
  creator_suggestion: "Character suggestion",
  creator_build: "Character build",
  privacy_pass: "Private chats pass",
  character_unlock: "Character unlock",
};

/** Memory debits are keyed by SOURCE, not meta.kind — the summariser and the
 *  extractor write source='summary'/'extraction' (chat-summarisation.ts,
 *  entity-extraction/index.ts). */
const DEBIT_SOURCE_LABEL: Record<string, string> = {
  summary: "Memory summary",
  extraction: "Memory extraction",
};

/** Task names worth a hand-written label; everything else (wand tasks, build
 *  rerolls) reads fine humanized. */
const TASK_LABEL: Record<string, string> = {
  studio_turn: "Studio reply",
  image_prompt_from_character: "Image prompt",
  image_prompt_from_persona: "Image prompt",
  image_prompt_from_scene: "Image prompt",
};

function humanizeTask(task: string): string {
  const words = task.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function ledgerEntryLabel(entry: {
  kind: string;
  source?: string | null;
  meta?: Record<string, unknown> | null;
}): string {
  if (entry.source === PROMO_SOURCE) {
    const metaKind = entry.meta?.kind;
    if (typeof metaKind === "string") {
      const label = (PROMO_META_KIND_LABEL as Record<string, string | undefined>)[metaKind];
      if (label) return label;
    }
    // A promo row without a known meta.kind still reads as promo, not "Top-up".
    return entry.kind === "credit" ? "Promo credit" : "Promo adjustment";
  }
  const metaKind = entry.meta?.kind;
  if (entry.kind === "debit") {
    const bySource = DEBIT_SOURCE_LABEL[entry.source ?? ""];
    if (bySource) return bySource;
    if (typeof metaKind === "string") {
      const label = DEBIT_META_KIND_LABEL[metaKind];
      if (label) return label;
      if (metaKind === "llm_task") {
        const task = entry.meta?.task;
        if (typeof task === "string" && task) return TASK_LABEL[task] ?? humanizeTask(task);
      }
    }
  }
  // The credit that reverses an unlock is an `adjustment` — say what it was.
  if (metaKind === CHARACTER_UNLOCK_REFUND_SOURCE) return "Character unlock refund";
  const label = KIND_LABEL[entry.kind];
  if (label) return label;
  return entry.kind.charAt(0).toUpperCase() + entry.kind.slice(1);
}

/** Turn a ledger row's meta JSON into labelled detail lines — the expandable
 *  drill-down on both the admin billing page and the user payments/usage
 *  pages (ONE map; the admin's local copy moved here).
 *
 *  `sessionId` is overloaded in ledger meta: on credits it's the Stripe
 *  Checkout session (stripe.ts topup meta), on debits it's the Studio session
 *  (images/generate.ts, studio turns) — labelled by row kind. */
export function ledgerDetailRows(entry: {
  kind: string;
  meta?: Record<string, unknown> | null;
}): Array<[string, string]> {
  const m = entry.meta ?? {};
  const out: Array<[string, string]> = [];
  const str = (v: unknown) => (v == null ? "" : String(v));
  if (m.kind === "summary") out.push(["Type", "Auto-summary"]);
  if (typeof m.task === "string" && m.task) out.push(["Task", humanizeTask(m.task)]);
  if (m.model) out.push(["Model", str(m.model)]);
  if (m.modelId) out.push(["Model", str(m.modelId)]);
  if (m.chatId) out.push(["Chat", str(m.chatId)]);
  if (m.characterId) out.push(["Character", str(m.characterId)]);
  if (m.imageId) out.push(["Image", str(m.imageId)]);
  if (m.note) out.push(["Note", str(m.note)]);
  if (m.sessionId) {
    out.push([entry.kind === "debit" ? "Studio session" : "Stripe session", str(m.sessionId)]);
  }
  if (m.chargeId) out.push(["Stripe charge", str(m.chargeId)]);
  if (m.paymentId) out.push(["Crypto payment", str(m.paymentId)]);
  if (m.disputeId) out.push(["Stripe dispute", str(m.disputeId)]);
  if (m.campaignId) out.push(["Promo campaign", str(m.campaignId)]);
  if (m.redemptionId) out.push(["Promo redemption", str(m.redemptionId)]);
  if (m.needsReview) out.push(["Needs review", "yes"]);
  return out;
}
