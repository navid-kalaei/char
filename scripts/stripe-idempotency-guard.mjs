// Static guard: every Stripe write that MINTS a durable object must make a
// conscious idempotency decision (audit S1).
//
//   npm run test:stripe-idempotency   (also part of test:guards)
//
// Why a guard and not a code review: the failure is invisible. An unkeyed
// `customers.create` under a read-then-create races into a SECOND Customer that
// no row points at — orphaned in Stripe forever, with nothing in the app to
// show for it. Reproduced against the real test API before the fix (2 customers,
// 1 orphan) and after (1).
//
// What it does NOT claim: an idempotency key only collapses retries that REPLAY
// THE SAME KEY. Verified live — two calls with freshly generated keys produce two
// objects, so a per-request `randomUUID()` protects nothing. A key is therefore
// only counted here when it is DERIVED from stable identity (a userId, an event
// id) rather than minted per call. Everything else is an explicit UNKEYED entry
// with a reason, which is the point: the next person adding a Stripe create has
// to choose, in writing.
//
// stripe-node already sends its own `stripe-node-retry-<uuid>` on every POST when
// maxNetworkRetries > 0 (default 2), so SDK-level network retries are covered
// without any of this. The gap this addresses is a retry from OUR caller.

import { readFileSync } from "node:fs";

const FILE = "src/lib/billing/stripe.ts";

// Every mint-a-durable-object call in the file, and the decision made about it.
// A call that appears in the source but not here (or vice versa) FAILS — the
// list cannot silently drift out of date.
// `argToken` must appear in THIS call's arguments (proof the call passes a key);
// `keyPattern` must appear somewhere in the file (proof of how it is DERIVED).
// Both, because the key can be built into a local and passed by name.
const DECISIONS = [
  {
    call: "customers.create",
    keyed: true,
    argToken: /idempotencyKey/,
    keyPattern: /idempotencyKey:\s*`cust-\$\{userId\}`/,
    why: "read-then-create race; cust-<userId> makes it once-per-user (S1)",
  },
  {
    call: "paymentIntents.create",
    keyed: true,
    argToken: /\bidem\b/,
    // CLIENT-supplied attempt id — the only token stable across a retry —
    // namespaced by the session userId and carrying every param that varies,
    // because a key replayed with different params is a hard 400.
    keyPattern:
      /idempotencyKey:\s*\n?\s*`topup-\$\{args\.userId\}-\$\{args\.attemptKey\}-\$\{cents\}-\$\{args\.savedPaymentMethodId \?\? "new"\}`/,
    why: "the saved-card path confirms server-side, so a duplicate create IS a double charge",
  },
  {
    call: "checkout.sessions.create",
    keyed: false,
    why:
      "analysed and left unkeyed: a Session is only charged if the user COMPLETES it, and they " +
      "can complete one at a time in one browser. A duplicate is an abandoned Session, never a " +
      "second charge — unlike paymentIntents.create, which this file confirms server-side.",
  },
  {
    call: "refunds.create",
    keyed: true,
    argToken: /idempotencyKey/,
    keyPattern: /idempotencyKey:\s*`efw-\$\{event\.id\}`/,
    why: "keyed on the Stripe event id — a redelivered EFW webhook must not refund twice",
  },
];

// `paymentIntents.confirm` must stay UNKEYED, and this is not a style point.
// A keyed confirm replays its CACHED response — e.g. a stale `requires_action`
// for an intent that has since succeeded — and the client would then run
// handleNextAction against a finished payment. Unkeyed, a second confirm throws
// `payment_intent_unexpected_state`, which the code reads as "go retrieve the
// live intent" rather than as a decline.
const MUST_STAY_UNKEYED = "paymentIntents.confirm";

const src = readFileSync(FILE, "utf8");
let pass = 0;
const failures = [];

/** The argument text of a call, from its open paren to the matching close. */
function callArgs(text, call) {
  const at = text.indexOf(`${call}(`);
  if (at === -1) return null;
  let depth = 0;
  const start = at + call.length;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

for (const d of DECISIONS) {
  const args = callArgs(src, d.call);
  if (args === null) {
    failures.push(`${d.call} — listed here but no longer called in ${FILE} (remove the entry)`);
    continue;
  }
  const has = d.keyed ? d.argToken.test(args) : /idempotencyKey/.test(args);
  if (d.keyed && !has) {
    failures.push(`${d.call} — MUST pass an idempotency key (${d.why})`);
  } else if (d.keyed && !d.keyPattern.test(src)) {
    failures.push(
      `${d.call} — passes a key, but not the stable-identity one this guard pins ` +
        `(${d.keyPattern}). A per-request uuid collapses nothing (measured).`,
    );
  } else if (!d.keyed && has) {
    failures.push(
      `${d.call} — now passes an idempotencyKey, but is recorded UNKEYED here. ` +
        `If that is deliberate, flip the entry to keyed with a keyPattern. Reason on file: ${d.why}`,
    );
  } else {
    pass++;
  }
}

// The confirm must not acquire a key (see MUST_STAY_UNKEYED).
const confirmArgs = callArgs(src, MUST_STAY_UNKEYED);
if (confirmArgs === null) {
  failures.push(`${MUST_STAY_UNKEYED} — no longer called; drop the MUST_STAY_UNKEYED check`);
} else if (/idempotencyKey|\bidem\b/.test(confirmArgs)) {
  failures.push(
    `${MUST_STAY_UNKEYED} — must stay UNKEYED: a keyed confirm replays a stale cached status ` +
      `and the client would act on a payment that already finished.`,
  );
} else {
  pass++;
}

// The one 4xx that must never be read as a decline still has to be handled.
if (!/payment_intent_unexpected_state/.test(src)) {
  failures.push(
    "payment_intent_unexpected_state is no longer handled — an idempotent create-replay returns " +
      "a STALE status, so re-confirming throws it, and treating that as a decline tells a CHARGED " +
      "user their card was refused.",
  );
} else {
  pass++;
}

// The list must cover every create in the file — a NEW one fails until a
// decision is written down.
for (const m of src.matchAll(/([\w.]+)\.create\(/g)) {
  const call = `${m[1]}.create`;
  if (!DECISIONS.some((d) => call.endsWith(d.call))) {
    failures.push(`${call} — a Stripe create with no idempotency decision recorded here`);
  }
}

if (failures.length) {
  console.error(`\n✗ stripe-idempotency: ${failures.length} problem(s):\n`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  console.error("\nSee docs/archive/reviews/code-quality-audit-2026-08-13.md §S1.\n");
}
console.log(`stripe-idempotency: ${pass} decision(s) upheld, ${failures.length} failing`);
process.exit(failures.length === 0 ? 0 : 1);
