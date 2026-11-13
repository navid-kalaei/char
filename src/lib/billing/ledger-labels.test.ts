// The ONE ledger label map, shared by the user billing page and the admin
// billing page. Promo entries are discriminated by (source, meta.kind), never
// by ledger kind — pin the mapping so the two pages can't drift apart again.

import { describe, expect, it } from "vitest";
import { ledgerEntryLabel } from "@/lib/billing/ledger-labels";
import { debitCategory } from "@/lib/billing/spend-categories";
import { PRIVACY_PASS_SOURCE } from "@/lib/privacy/pass-config";

describe("ledgerEntryLabel", () => {
  it("labels promo rows by meta.kind under the promo source", () => {
    expect(ledgerEntryLabel({ kind: "credit", source: "promo", meta: { kind: "promo_code" } })).toBe("Promo code");
    expect(ledgerEntryLabel({ kind: "credit", source: "promo", meta: { kind: "topup_bonus" } })).toBe("Top-up bonus");
    expect(ledgerEntryLabel({ kind: "adjustment", source: "promo", meta: { kind: "promo_expiry" } })).toBe("Promo credit expired");
    expect(ledgerEntryLabel({ kind: "adjustment", source: "promo", meta: { kind: "promo_clawback" } })).toBe("Promo credit reversed");
  });

  it("keeps a promo row promo-flavored even without a known meta.kind", () => {
    expect(ledgerEntryLabel({ kind: "credit", source: "promo", meta: null })).toBe("Promo credit");
    expect(ledgerEntryLabel({ kind: "adjustment", source: "promo", meta: { kind: "??" } })).toBe("Promo adjustment");
  });

  it("labels non-promo kinds from the kind map, capitalizing unknowns", () => {
    expect(ledgerEntryLabel({ kind: "credit", source: "stripe", meta: { kind: "promo_code" } })).toBe("Top-up");
    expect(ledgerEntryLabel({ kind: "debit", source: null, meta: null })).toBe("Inference");
    expect(ledgerEntryLabel({ kind: "refund", source: "stripe" })).toBe("Refund");
    expect(ledgerEntryLabel({ kind: "chargeback", source: "stripe" })).toBe("Chargeback");
    expect(ledgerEntryLabel({ kind: "adjustment", source: "admin" })).toBe("Adjustment");
    expect(ledgerEntryLabel({ kind: "mystery", source: null })).toBe("Mystery");
  });
});

describe("ledgerEntryLabel — spend-category producers", () => {
  it("labels product debits by meta.kind", () => {
    expect(ledgerEntryLabel({ kind: "debit", source: "inference", meta: { kind: "image_generation" } })).toBe("Image");
    expect(ledgerEntryLabel({ kind: "debit", source: "inference", meta: { kind: "creator_suggestion" } })).toBe("Character suggestion");
    expect(ledgerEntryLabel({ kind: "debit", source: "inference", meta: { kind: "creator_build" } })).toBe("Character build");
  });

  it("labels memory debits by SOURCE (summary/extraction)", () => {
    expect(ledgerEntryLabel({ kind: "debit", source: "summary", meta: { kind: "summary" } })).toBe("Memory summary");
    expect(ledgerEntryLabel({ kind: "debit", source: "extraction", meta: { kind: "extraction" } })).toBe("Memory extraction");
  });

  it("labels llm_task debits from meta.task, humanizing unknowns", () => {
    expect(ledgerEntryLabel({ kind: "debit", source: "inference", meta: { kind: "llm_task", task: "studio_turn" } })).toBe("Studio reply");
    expect(ledgerEntryLabel({ kind: "debit", source: "inference", meta: { kind: "llm_task", task: "image_prompt_from_scene" } })).toBe("Image prompt");
    expect(ledgerEntryLabel({ kind: "debit", source: "inference", meta: { kind: "llm_task", task: "enhance_description" } })).toBe("Enhance description");
    expect(ledgerEntryLabel({ kind: "debit", source: "inference", meta: { kind: "llm_task" } })).toBe("Inference");
  });

  it("tagged chat debits read as Chat reply; legacy untagged ones stay Inference", () => {
    expect(ledgerEntryLabel({ kind: "debit", source: "inference", meta: { kind: "chat", model: "m" } })).toBe("Chat reply");
    expect(ledgerEntryLabel({ kind: "debit", source: "inference", meta: { model: "m" } })).toBe("Inference");
  });

  it("a Privacy Pass debit says what was bought and lands in its own spend category", () => {
    const row = { kind: "debit", source: PRIVACY_PASS_SOURCE, meta: { kind: PRIVACY_PASS_SOURCE } };
    expect(ledgerEntryLabel(row)).toBe("Private chats pass");
    expect(debitCategory(row)).toBe("privacy_pass");
  });
});
