import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PAYMENT_PROVIDER_IDS, parsePaymentRails } from "@/lib/billing/payment-providers";

// CHAR_PAYMENT_RAILS — the operator's payment-method switch. Two halves read it:
// parsePaymentRails at runtime and scripts/check-env.mjs before a deploy. These
// pin both, and that they agree on the set of rails.

describe("parsePaymentRails", () => {
  it("unset / blank = null (every keyed rail, the pre-switch behaviour)", () => {
    expect(parsePaymentRails(undefined)).toBeNull();
    expect(parsePaymentRails("")).toBeNull();
    expect(parsePaymentRails(" , ")).toBeNull();
  });

  it("none = no rail", () => {
    expect(parsePaymentRails("none")).toEqual([]);
    expect(parsePaymentRails(" NONE ")).toEqual([]);
  });

  it("a list selects exactly those rails, registry-ordered, case/space tolerant", () => {
    expect(parsePaymentRails("nowpayments")).toEqual(["nowpayments"]);
    expect(parsePaymentRails("stripe")).toEqual(["stripe"]);
    expect(parsePaymentRails(" NowPayments , stripe ")).toEqual(["stripe", "nowpayments"]);
  });

  it("an unknown token is dropped — never widens to 'all'", () => {
    expect(parsePaymentRails("strpe")).toEqual([]);
    expect(parsePaymentRails("strpe,nowpayments")).toEqual(["nowpayments"]);
    expect(parsePaymentRails("none,stripe")).toEqual(["stripe"]);
  });
});

describe("check-env.mjs CHAR_PAYMENT_RAILS", () => {
  const dir = mkdtempSync(join(tmpdir(), "char-rails-env-"));
  const STRIPE = ["STRIPE_SECRET_KEY=sk_test_x", "STRIPE_WEBHOOK_SECRET=whsec_abc"];
  const NP = ["NOWPAYMENTS_API_KEY=k", "NOWPAYMENTS_IPN_SECRET=s"];

  // Only the payments block is asserted on; unrelated rules may error on this
  // minimal file, so read the messages, not the exit code.
  function run(lines: string[]): string {
    const file = join(dir, `env-${Math.random().toString(36).slice(2)}`);
    writeFileSync(file, `${lines.join("\n")}\n`);
    try {
      return execFileSync("node", ["scripts/check-env.mjs", file], { encoding: "utf8" });
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string };
      return `${err.stdout ?? ""}${err.stderr ?? ""}`;
    }
  }

  it("rail ids mirror PAYMENT_PROVIDER_IDS (drift guard)", () => {
    const src = readFileSync(join(process.cwd(), "scripts/check-env.mjs"), "utf8");
    const block = /const RAIL_KEYS = \{([\s\S]*?)\n\};/.exec(src)?.[1] ?? "";
    const ids = [...block.matchAll(/^\s*([a-z_]+):/gm)].map((m) => m[1]);
    expect(ids).toEqual([...PAYMENT_PROVIDER_IDS]);
  });

  it("missing / blank is an error (mandatory)", () => {
    expect(run([...STRIPE])).toMatch(/✗ CHAR_PAYMENT_RAILS is REQUIRED/);
    expect(run(["CHAR_PAYMENT_RAILS=", ...STRIPE])).toMatch(/✗ CHAR_PAYMENT_RAILS is REQUIRED/);
  });

  it("an unknown rail is an error", () => {
    expect(run(["CHAR_PAYMENT_RAILS=stripe,paypal", ...STRIPE])).toMatch(/✗ CHAR_PAYMENT_RAILS has an unknown rail "paypal"/);
    expect(run(["CHAR_PAYMENT_RAILS=none,stripe", ...STRIPE])).toMatch(/unknown rail "none"/);
  });

  it("a listed rail without its keys is an error", () => {
    const out = run(["CHAR_PAYMENT_RAILS=stripe,nowpayments", ...STRIPE]);
    expect(out).toMatch(/✗ CHAR_PAYMENT_RAILS lists nowpayments but NOWPAYMENTS_API_KEY \+ NOWPAYMENTS_IPN_SECRET blank/);
    expect(out).toMatch(/payment rails active: stripe/);
  });

  it("both rails keyed + listed passes the block", () => {
    const out = run(["CHAR_PAYMENT_RAILS=stripe,nowpayments", ...STRIPE, ...NP]);
    expect(out).toMatch(/✓ payment rails active: stripe, nowpayments/);
    expect(out).not.toMatch(/CHAR_PAYMENT_RAILS (is REQUIRED|has an unknown|lists)/);
  });

  it("keyed but unlisted warns (switched off), it is not an error", () => {
    const out = run(["CHAR_PAYMENT_RAILS=nowpayments", ...STRIPE, ...NP]);
    expect(out).toMatch(/⚠ stripe keys set but stripe is not in CHAR_PAYMENT_RAILS/);
    expect(out).not.toMatch(/✗ .*CHAR_PAYMENT_RAILS/);
  });

  it("none warns; a managed key with no active rail warns", () => {
    const out = run(["CHAR_PAYMENT_RAILS=none", "OPENROUTER_MANAGED_KEY=x", ...STRIPE]);
    expect(out).toMatch(/⚠ CHAR_PAYMENT_RAILS=none/);
    expect(out).toMatch(/OPENROUTER_MANAGED_KEY set with no active payment rail/);
  });
});
