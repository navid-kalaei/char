// The ONE copy of the Stripe CLI test-mode top-up steps (fragility rule 3):
// the listen signing secret, the forwarding listener, and the real confirm of a
// PaymentIntent with a NAMED test payment method (never a raw card number —
// CLAUDE.md "Stripe testing"). Used by scripts/studio-livefire.mjs and by the
// visual program's fundUser() (scripts/lib/visual-flow.ts). Recipe:
// docs/architecture/billing-reserve-and-reasoning.md §7.

import { spawn, spawnSync } from "node:child_process";

/** A test-mode key AND the `stripe` CLI on PATH — the preconditions for a live-fire run. */
export function stripeCliReady(key) {
  if (!key?.startsWith("sk_test_")) return false;
  return spawnSync("stripe", ["version"], { stdio: "ignore" }).status === 0;
}

function assertTestKey(key) {
  if (!key?.startsWith("sk_test_")) throw new Error("stripe-testmode: refusing a key that is not sk_test_…");
}

/** The signing secret `stripe listen` signs forwarded events with. Stable per
 *  account + device, so a server booted with it verifies a later listener's
 *  deliveries. Boot the server with STRIPE_WEBHOOK_SECRET set to this. */
export function stripeListenSecret(key) {
  assertTestKey(key);
  const res = spawnSync("stripe", ["listen", "--print-secret", "--api-key", key], { encoding: "utf8" });
  const secret = (res.stdout ?? "").trim();
  if (!secret.startsWith("whsec_")) {
    throw new Error(`stripe-testmode: could not obtain a listen signing secret: ${res.stderr}`);
  }
  return secret;
}

/** Forward the given events to `forwardTo`. `ready` resolves on the CLI's
 *  "Ready!" line (rejects after 30 s); `stop()` kills the listener's group. */
export function startStripeListener({ key, forwardTo, events }) {
  assertTestKey(key);
  const child = spawn(
    "stripe",
    ["listen", "--api-key", key, "--forward-to", forwardTo, "--events", events.join(",")],
    { detached: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  let tail = "";
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`stripe listen never became ready:\n${tail}`)), 30_000);
    const onData = (buf) => {
      tail = (tail + String(buf)).slice(-2000);
      if (tail.includes("Ready!")) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", () => {
      clearTimeout(timer);
      reject(new Error(`stripe listen exited:\n${tail}`));
    });
  });
  ready.catch(() => {}); // a caller that never awaits must not crash on an unhandled rejection
  const stop = () => {
    if (!child.pid || child.exitCode !== null) return;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  };
  return { child, ready, stop };
}

/** Other `stripe listen` processes on this machine. The CLI delivers every
 *  account event to EVERY listener, so one forwarding to the dev server (:3000)
 *  also receives a test run's events, and that server records `webhook_event`
 *  rows for a user its own database has never seen (test:db-residue flags
 *  them). Warn, don't kill: the other listener is not ours. */
export function warnOtherStripeListeners(forwardTo) {
  const ps = spawnSync("ps", ["-Ao", "command"], { encoding: "utf8" }).stdout ?? "";
  const others = ps
    .split("\n")
    .filter((l) => /(^|\/)stripe listen/.test(l) && !l.includes("--print-secret") && !l.includes(forwardTo));
  for (const l of others) {
    console.warn(`  ⚠ another Stripe listener will ALSO receive these test events: ${l.trim()}`);
  }
  return others;
}

/** Confirm a PaymentIntent (by its client secret) with `pm_card_visa`, the way
 *  the Payment Element would. Returns the PI id and Stripe's response body. */
export async function confirmTestPaymentIntent({ key, clientSecret, returnUrl }) {
  assertTestKey(key);
  const paymentIntentId = clientSecret.split("_secret")[0];
  const res = await fetch(`https://api.stripe.com/v1/payment_intents/${paymentIntentId}/confirm`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
    // return_url: dynamic payment methods demand one at confirm (the real
    // Payment Element supplies it); a card never actually redirects.
    body: `payment_method=pm_card_visa&return_url=${encodeURIComponent(returnUrl)}`,
  });
  const body = await res.json();
  return { paymentIntentId, ok: res.ok && body.status === "succeeded", body };
}
