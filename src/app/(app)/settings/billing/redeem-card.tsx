"use client";

// Redeem-a-code card for /settings/billing. Every API outcome is its OWN state
// — in particular a network/unknown failure must never render as "invalid
// code" (fragility rule 13): the server's uniform invalid-code message is only
// shown when the server actually said invalid_code.

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError, apiSend } from "@/lib/api-client";
import { PromoRedeemResponseSchema, RateLimitedBodySchema } from "@/lib/validators";
import { sendVerificationEmail } from "@/lib/auth/client";
import { PROMO_REDEEM_API } from "@/lib/api-urls";

type RedeemState =
  | { s: "idle" }
  | { s: "busy" }
  | { s: "success"; amountUsd: number; balanceUsd: number }
  | { s: "invalid"; message: string } // the server's uniform anti-enumeration copy
  | { s: "already"; message: string }
  | { s: "unverified"; message: string }
  | { s: "rate_limited"; until: number; message: string }
  | { s: "failed"; message: string }; // network / unexpected — distinct copy, never "invalid code"

function usd(n: number): string {
  return `$${n.toFixed(2)}`;
}

function secondsUntil(until: number | null): number {
  return until === null ? 0 : Math.max(0, Math.ceil((until - Date.now()) / 1000));
}

/** Seconds until `until` (epoch ms), ticking once a second. The interval is
 *  torn down by the effect destructor (rule 12); a deadline CHANGE resets the
 *  value during render (the adjust-state-in-render pattern), not in the effect. */
function useCountdown(until: number | null): number {
  const [remaining, setRemaining] = React.useState(() => secondsUntil(until));
  const [lastUntil, setLastUntil] = React.useState(until);
  if (until !== lastUntil) {
    setLastUntil(until);
    setRemaining(secondsUntil(until));
  }
  React.useEffect(() => {
    if (until === null) return;
    const timer = setInterval(() => setRemaining(secondsUntil(until)), 1000);
    return () => clearInterval(timer);
  }, [until]);
  return remaining;
}

function VerifyEmailNotice({ email, detail }: { email: string; detail: string }) {
  const [state, setState] = React.useState<"idle" | "sending" | "sent" | "failed">("idle");
  return (
    <div className="rounded-lg border border-warning/30 bg-warning/10 px-4 py-3 text-sm">
      <p className="text-warning">{detail}</p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={state === "sending" || state === "sent"}
          onClick={() => {
            setState("sending");
            sendVerificationEmail({ email, callbackURL: "/settings/billing" })
              .then(() => setState("sent"))
              .catch(() => setState("failed"));
          }}
        >
          {state === "sending"
            ? "Sending…"
            : state === "sent"
              ? "Email sent ✓"
              : "Resend verification email"}
        </Button>
        {state === "failed" ? (
          <span className="text-destructive">Couldn't send — try again.</span>
        ) : null}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Already verified? Sign out and back in to refresh your session.
      </p>
    </div>
  );
}

export function RedeemCard({
  email,
  emailVerified,
  onRedeemed,
}: {
  email: string;
  emailVerified: boolean;
  onRedeemed: () => void;
}) {
  const [code, setCode] = React.useState("");
  const [state, setState] = React.useState<RedeemState>({ s: "idle" });
  const secondsLeft = useCountdown(state.s === "rate_limited" ? state.until : null);
  const coolingDown = state.s === "rate_limited" && secondsLeft > 0;
  const busy = state.s === "busy";

  async function redeem() {
    const trimmed = code.trim();
    if (!trimmed || busy || coolingDown) return;
    setState({ s: "busy" });
    try {
      const data = await apiSend(
        "POST",
        PROMO_REDEEM_API,
        { code: trimmed },
        PromoRedeemResponseSchema,
      );
      setCode("");
      setState({ s: "success", amountUsd: data.amountUsd, balanceUsd: data.balanceUsd });
      onRedeemed();
    } catch (err) {
      if (err instanceof ApiError) {
        switch (err.code) {
          case "invalid_code":
            setState({ s: "invalid", message: err.message });
            return;
          case "already_redeemed":
            setState({ s: "already", message: err.message });
            return;
          case "email_unverified":
            setState({ s: "unverified", message: err.message });
            return;
          case "rate_limited": {
            const parsed = RateLimitedBodySchema.safeParse(err.body);
            const retrySec = parsed.success ? parsed.data.retryAfterSec : 60;
            setState({
              s: "rate_limited",
              until: Date.now() + retrySec * 1000,
              message: err.message,
            });
            return;
          }
          default:
            break; // unknown code → the generic failure below, never "invalid code"
        }
      }
      setState({
        s: "failed",
        message:
          "Couldn't reach the server — your code wasn't redeemed. Check your connection and try again.",
      });
    }
  }

  return (
    <div className="space-y-3">
      {/* Stale-cookie caveat: the session caches emailVerified, so this stays
          submittable — the server is the truth either way. */}
      {!emailVerified && state.s !== "unverified" ? (
        <VerifyEmailNotice
          email={email}
          detail="Codes can only be redeemed with a verified email address."
        />
      ) : null}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void redeem();
        }}
        className="flex items-end gap-3"
      >
        <div className="space-y-1">
          <Label htmlFor="promo-code">Promo code</Label>
          <Input
            id="promo-code"
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              // Typing clears a stale outcome — except a live cooldown, which
              // holds server-side regardless of what's typed.
              if (state.s !== "idle" && state.s !== "rate_limited") setState({ s: "idle" });
            }}
            placeholder="e.g. SUMMER25…"
            autoComplete="off"
            spellCheck={false}
            // Codes are matched upper-cased (normalizeCode), so start on capitals.
            autoCapitalize="characters"
            autoCorrect="off"
            enterKeyHint="go"
            maxLength={64}
            className="w-48 font-mono uppercase placeholder:font-sans placeholder:normal-case"
          />
        </div>
        <Button type="submit" disabled={busy || coolingDown || code.trim() === ""}>
          {busy ? "Redeeming…" : "Redeem"}
        </Button>
      </form>
      <div aria-live="polite">
        {state.s === "success" ? (
          <p className="text-sm text-success">
            Code redeemed — {usd(state.amountUsd)} added. New balance {usd(state.balanceUsd)}.
          </p>
        ) : state.s === "invalid" ? (
          <p className="text-sm text-destructive">{state.message}</p>
        ) : state.s === "already" ? (
          <p className="text-sm text-warning">{state.message}</p>
        ) : state.s === "unverified" ? (
          <VerifyEmailNotice email={email} detail={state.message} />
        ) : state.s === "rate_limited" ? (
          <p className="text-sm text-warning">
            {coolingDown
              ? `${state.message} You can try again in ${secondsLeft}s.`
              : "You can try again now."}
          </p>
        ) : state.s === "failed" ? (
          <p className="text-sm text-destructive">{state.message}</p>
        ) : null}
      </div>
    </div>
  );
}
