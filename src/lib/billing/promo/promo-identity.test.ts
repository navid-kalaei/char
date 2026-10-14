import { describe, expect, it } from "vitest";
import { normalizePromoEmail } from "@/lib/billing/promo/promo-identity";

describe("normalizePromoEmail — one mailbox, one identity (audit F7)", () => {
  it.each([
    ["Jane.Doe+promo@Gmail.com", "janedoe@gmail.com"],
    ["j.a.n.e.d.o.e@googlemail.com", "janedoe@gmail.com"],
    ["  janedoe@gmail.com  ", "janedoe@gmail.com"],
    ["jane.doe+x@outlook.com", "jane.doe@outlook.com"],
    ["Jane.Doe@Example.COM", "jane.doe@example.com"],
  ])("%s → %s", (raw, want) => {
    expect(normalizePromoEmail(raw)).toBe(want);
  });
  it("keeps dots outside Gmail (they are a different mailbox there)", () => {
    expect(normalizePromoEmail("a.b@proton.me")).not.toBe(normalizePromoEmail("ab@proton.me"));
  });
  it.each(["", "no-at-sign", "@gmail.com", "jane@", "+tag@gmail.com"])("%j is not an address", (raw) => {
    expect(normalizePromoEmail(raw)).toBeNull();
  });
});
