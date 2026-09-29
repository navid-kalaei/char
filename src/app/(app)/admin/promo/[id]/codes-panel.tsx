"use client";

// Codes table + generation for a redemption_code campaign. Killing a leaked
// code is ONE click (runbook §5) — no confirm on the disable toggle.

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { apiSend } from "@/lib/api-client";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import {
  MAX_CUSTOM_CODE_GRANT_MICRO,
  MIN_CUSTOM_CODE_LENGTH,
} from "@/lib/billing/promo/promo-config";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import type { CodeRow } from "@/lib/billing/promo/promo-admin";
import { adminPromoErrorMessage } from "../admin-error-messages";
import { fmtDate } from "../promo-ui";
import { adminPromoCodesApi } from "@/lib/api-urls";
import { AdminPromoCodesResponseSchema } from "@/lib/validators";

function codeStatus(c: CodeRow): { variant: "active" | "warning" | "error"; label: string } {
  if (c.disabled) return { variant: "error", label: "disabled" };
  if (c.expiresAt !== null && new Date(c.expiresAt).getTime() <= Date.now()) {
    return { variant: "warning", label: "expired" };
  }
  if (c.maxRedemptions !== null && c.redeemedCount >= c.maxRedemptions) {
    return { variant: "warning", label: "exhausted" };
  }
  return { variant: "active", label: "live" };
}

export function CodesPanel({
  campaignId,
  amountMicro,
  codes,
  onChanged,
}: {
  campaignId: string;
  /** Per-redemption grant (null when the stored config doesn't parse). */
  amountMicro: number | null;
  codes: CodeRow[];
  onChanged: () => void;
}) {
  const codesUrl = adminPromoCodesApi(campaignId);

  // Transient "Copied" flag; the timeout lives in a ref and dies with the
  // component (rule 12).
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const copyTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    []
  );
  const copy = (id: string, code: string) => {
    navigator.clipboard
      .writeText(code)
      .then(() => {
        setCopiedId(id);
        if (copyTimer.current) clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => setCopiedId(null), 1500);
      })
      // Clipboard permission denied → no "Copied ✓" lie, no unhandled rejection.
      .catch(() => {});
  };

  const [togglingId, setTogglingId] = React.useState<string | null>(null);
  const [toggleError, setToggleError] = React.useState<string | null>(null);
  async function toggleDisabled(c: CodeRow) {
    setTogglingId(c.id);
    setToggleError(null);
    try {
      await apiSend("PATCH", codesUrl, { codeId: c.id, disabled: !c.disabled });
      onChanged();
    } catch (err) {
      setToggleError(adminPromoErrorMessage(err));
    } finally {
      setTogglingId(null);
    }
  }

  // Generation. Custom codes are pre-checked against the $5 ceiling so the
  // admin learns BEFORE the server 400 — the server still decides.
  const [mode, setMode] = React.useState<"bulk" | "custom">("bulk");
  const [count, setCount] = React.useState("10");
  const [customCode, setCustomCode] = React.useState("");
  const [maxRedemptions, setMaxRedemptions] = React.useState("");
  const [expiresAt, setExpiresAt] = React.useState("");
  const [batch, setBatch] = React.useState<string[] | null>(null);
  const customBlocked = amountMicro !== null && amountMicro > MAX_CUSTOM_CODE_GRANT_MICRO;

  const generate = useAsyncAction(async () => {
    try {
      const data = await apiSend(
        "POST",
        codesUrl,
        {
          ...(mode === "bulk"
            ? { count: Math.max(1, Math.min(1000, Math.floor(Number(count) || 1))) }
            : { code: customCode.trim() }),
          ...(maxRedemptions.trim() !== "" ? { maxRedemptions: Number(maxRedemptions) } : {}),
          ...(expiresAt !== "" ? { expiresAt: new Date(expiresAt).toISOString() } : {}),
        },
        AdminPromoCodesResponseSchema,
      );
      setBatch(data.codes);
      setCustomCode("");
      onChanged();
    } catch (err) {
      throw new Error(adminPromoErrorMessage(err));
    }
  });

  return (
    <section className="space-y-4 rounded-xl border bg-card p-6">
      <h2 className="text-lg font-semibold">Codes</h2>

      {/* Generate */}
      <div className="space-y-3 rounded-lg border bg-background/40 p-4">
        <div className="flex items-center gap-4 text-sm">
          <label className="flex items-center gap-1.5">
            <input type="radio" name="gen-mode" checked={mode === "bulk"} onChange={() => setMode("bulk")} />
            Bulk (unguessable)
          </label>
          <label className="flex items-center gap-1.5">
            <input type="radio" name="gen-mode" checked={mode === "custom"} onChange={() => setMode("custom")} />
            Custom code
          </label>
        </div>
        <div className="flex flex-wrap items-end gap-4">
          {mode === "bulk" ? (
            <div className="space-y-1">
              <Label htmlFor="gen-count">How many (1–1000)</Label>
              <Input
                id="gen-count"
                type="number"
                min="1"
                max="1000"
                step="1"
                value={count}
                onChange={(e) => setCount(e.target.value)}
                className="w-28"
              />
            </div>
          ) : (
            <div className="space-y-1">
              <Label htmlFor="gen-code">Code (≥ {MIN_CUSTOM_CODE_LENGTH} letters/digits)</Label>
              <Input
                id="gen-code"
                value={customCode}
                onChange={(e) => setCustomCode(e.target.value)}
                placeholder="e.g. SUMMER25…"
                maxLength={64}
                disabled={customBlocked}
                className="w-48 font-mono uppercase placeholder:font-sans placeholder:normal-case"
              />
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor="gen-max">Max redemptions (optional)</Label>
            <Input
              id="gen-max"
              type="number"
              min="1"
              step="1"
              value={maxRedemptions}
              onChange={(e) => setMaxRedemptions(e.target.value)}
              placeholder="unlimited"
              className="w-36"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="gen-expiry">Code expires (optional, local time)</Label>
            <Input
              id="gen-expiry"
              type="datetime-local"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
              className="w-56"
            />
          </div>
          <Button
            type="button"
            onClick={() => void generate.run()}
            disabled={generate.busy || (mode === "custom" && (customBlocked || customCode.trim() === ""))}
          >
            {generate.busy ? "Generating…" : "Generate"}
          </Button>
        </div>
        {mode === "custom" && customBlocked ? (
          <p className="text-xs text-warning">
            Custom codes unavailable — this campaign grants more than $
            {MAX_CUSTOM_CODE_GRANT_MICRO / MICRO_PER_USD} per redemption, so codes
            must be auto-generated (guessable codes cap at the ceiling).
          </p>
        ) : null}
        {generate.error ? <p className="text-sm text-destructive">✗ {generate.error}</p> : null}
        {batch !== null && batch.length > 0 ? (
          <div className="space-y-2">
            <p className="text-sm text-success">
              {batch.length} code{batch.length === 1 ? "" : "s"} generated — copy
              them now; this batch view goes away on reload.
            </p>
            <Textarea readOnly value={batch.join("\n")} rows={Math.min(8, batch.length)} className="font-mono" />
            <Button type="button" variant="outline" size="sm" onClick={() => copy("batch", batch.join("\n"))}>
              {copiedId === "batch" ? "Copied ✓" : "Copy all"}
            </Button>
          </div>
        ) : null}
      </div>

      {toggleError ? (
        <p className="text-sm text-destructive" role="alert">
          ✗ {toggleError}
        </p>
      ) : null}

      {codes.length === 0 ? (
        <p className="text-sm text-muted-foreground">No codes yet — generate some above.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-4 py-2 font-medium">Code</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2 text-right font-medium">Redeemed</th>
                <th className="px-4 py-2 font-medium">Expires</th>
                <th className="px-4 py-2 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {codes.map((c) => {
                const status = codeStatus(c);
                return (
                  <tr key={c.id} className="hover:bg-muted/20">
                    <td className="px-4 py-2">
                      <span className="font-mono">{c.code}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="ml-2"
                        onClick={() => copy(c.id, c.code)}
                        aria-label={`Copy code ${c.code}`}
                      >
                        {copiedId === c.id ? "Copied ✓" : "Copy"}
                      </Button>
                    </td>
                    <td className="px-4 py-2">
                      <StatusBadge variant={status.variant} size="xs">
                        {status.label}
                      </StatusBadge>
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums">
                      {c.redeemedCount} / {c.maxRedemptions ?? "∞"}
                    </td>
                    {/* Seeded from the server page, so this renders twice — see redemptions-panel. */}
                    <td className="px-4 py-2 text-muted-foreground" suppressHydrationWarning>
                      {fmtDate(c.expiresAt)}
                    </td>
                    <td className="px-4 py-2 text-right">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={togglingId === c.id}
                        onClick={() => void toggleDisabled(c)}
                      >
                        {togglingId === c.id ? "…" : c.disabled ? "Enable" : "Disable"}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
