"use client";

// Kind-specific campaign-config field groups, shared by the create form and
// the detail page's config editor so each kind's form exists ONCE.
//
// Validation strategy: no hand-mirrored rules. The form builds a config object
// (omitting empty optionals — the schemas are .strict() and never want null)
// and safeParses it with the SAME zod schemas the backend validates with
// (promo-config is client-safe by design). Issues map back to fields by path.
// Money inputs hold USD strings; usdToMicro at the submit edge is the ONE
// conversion point.

import * as React from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  MAX_CUSTOM_CODE_GRANT_MICRO,
  MAX_GRANT_MICRO,
  MAX_SIGNUP_GRANT_EXPIRES_DAYS,
  RedemptionCodeConfigSchema,
  SignupGrantConfigSchema,
  TopupBonusConfigSchema,
} from "@/lib/billing/promo/promo-config";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";

/** "" → undefined (omit the key); garbage → NaN (the schema's int check
 *  refuses it with a per-field message, same as the server would). */
export function usdToMicro(s: string): number | undefined {
  const t = s.trim();
  if (t === "") return undefined;
  return Math.round(Number(t) * MICRO_PER_USD);
}

function intOrUndefined(s: string): number | undefined {
  const t = s.trim();
  if (t === "") return undefined;
  return Number(t);
}

export function microToUsdInput(m: number | null | undefined): string {
  return m === null || m === undefined ? "" : String(m / MICRO_PER_USD);
}

/** ISO → the value a `datetime-local` input wants (viewer-local, minutes). */
export function isoToLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const MAX_GRANT_USD = MAX_GRANT_MICRO / MICRO_PER_USD;

/** Operator-facing copy per config field — raw zod messages leak µUSD units
 *  ("expected number to be <=100000000"). Ceilings derive from the constants. */
const FRIENDLY_FIELD_MESSAGE: Record<string, string> = {
  amountMicro: `Enter a dollar amount from $0.01 up to $${MAX_GRANT_USD}.`,
  bonusPercent: "Percent must be a whole number from 1 to 100.",
  bonusMicro: `Enter a bonus dollar amount up to $${MAX_GRANT_USD}.`,
  maxBonusMicro: `Enter a cap up to $${MAX_GRANT_USD}.`,
  minTopupMicro: "Minimum top-up must be $0 or more.",
  perUserCapMicro: "Enter a per-user cap above $0.",
  expiresDays: "Expiry must be a whole number of days.",
  _root: "Choose percent or flat, and enter the bonus.",
};

/** zod issues → { fieldName | "_root": message }, first issue per field wins;
 *  known fields get the friendly copy, unknown ones fall back to zod's. */
function issueMap(error: { issues: { path: PropertyKey[]; message: string }[] }): Record<string, string> {
  const map: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = typeof issue.path[0] === "string" ? issue.path[0] : "_root";
    map[key] ??= FRIENDLY_FIELD_MESSAGE[key] ?? issue.message;
  }
  return map;
}

function FieldError({ message }: { message?: string }) {
  return message ? <p className="text-xs text-destructive">✗ {message}</p> : null;
}

// ── redemption_code ─────────────────────────────────────────────────────────

export interface RedemptionCodeFormState {
  amountUsd: string;
  expiresDays: string;
}

export function redemptionFormState(config?: {
  amountMicro: number;
  expiresDays?: number;
}): RedemptionCodeFormState {
  return {
    amountUsd: microToUsdInput(config?.amountMicro),
    expiresDays: config?.expiresDays !== undefined ? String(config.expiresDays) : "",
  };
}

export function buildRedemptionConfig(f: RedemptionCodeFormState): Record<string, unknown> {
  const amountMicro = usdToMicro(f.amountUsd);
  const expiresDays = intOrUndefined(f.expiresDays);
  return {
    ...(amountMicro !== undefined ? { amountMicro } : {}),
    ...(expiresDays !== undefined ? { expiresDays } : {}),
  };
}

/** safeParse with the backend's own schema → null (valid) or field errors. */
export function validateRedemptionConfig(
  f: RedemptionCodeFormState
): Record<string, string> | null {
  const parsed = RedemptionCodeConfigSchema.safeParse(buildRedemptionConfig(f));
  return parsed.success ? null : issueMap(parsed.error);
}

export function RedemptionCodeFields({
  state,
  onChange,
  issues,
}: {
  state: RedemptionCodeFormState;
  onChange: (next: RedemptionCodeFormState) => void;
  issues: Record<string, string>;
}) {
  const amountMicro = usdToMicro(state.amountUsd);
  const overCustomCeiling =
    amountMicro !== undefined && amountMicro > MAX_CUSTOM_CODE_GRANT_MICRO;
  return (
    <div className="flex flex-wrap gap-4">
      <div className="space-y-1">
        <Label htmlFor="cfg-amount">Amount per redemption (USD)</Label>
        <Input
          id="cfg-amount"
          type="number"
          min="0"
          step="0.01"
          value={state.amountUsd}
          onChange={(e) => onChange({ ...state, amountUsd: e.target.value })}
          className="w-40"
        />
        <FieldError message={issues.amountMicro} />
        {overCustomCeiling ? (
          <p className="max-w-64 text-xs text-warning">
            Over ${MAX_CUSTOM_CODE_GRANT_MICRO / MICRO_PER_USD} per code: custom
            (human-readable) codes are disallowed for this campaign — codes must
            be auto-generated.
          </p>
        ) : null}
      </div>
      <div className="space-y-1">
        <Label htmlFor="cfg-expires">Grant expires after (days, optional)</Label>
        <Input
          id="cfg-expires"
          type="number"
          min="1"
          step="1"
          value={state.expiresDays}
          onChange={(e) => onChange({ ...state, expiresDays: e.target.value })}
          placeholder="never"
          className="w-40"
        />
        <FieldError message={issues.expiresDays} />
      </div>
    </div>
  );
}

// ── signup_grant ────────────────────────────────────────────────────────────
// Same two fields as a code campaign (so it reuses that form state and
// builder), but the amount is capped like a guessable code and the expiry is
// REQUIRED — the welcome credit goes to anyone with a mailbox.

const MAX_SIGNUP_GRANT_USD = MAX_CUSTOM_CODE_GRANT_MICRO / MICRO_PER_USD;

export function validateSignupGrantConfig(
  f: RedemptionCodeFormState
): Record<string, string> | null {
  const parsed = SignupGrantConfigSchema.safeParse(buildRedemptionConfig(f));
  if (parsed.success) return null;
  const map = issueMap(parsed.error);
  if (map.amountMicro) map.amountMicro = `Enter a dollar amount from $0.01 up to $${MAX_SIGNUP_GRANT_USD}.`;
  if (map.expiresDays) map.expiresDays = `Expiry is required: 1 to ${MAX_SIGNUP_GRANT_EXPIRES_DAYS} days.`;
  return map;
}

export function SignupGrantFields({
  state,
  onChange,
  issues,
}: {
  state: RedemptionCodeFormState;
  onChange: (next: RedemptionCodeFormState) => void;
  issues: Record<string, string>;
}) {
  return (
    <div className="flex flex-wrap gap-4">
      <div className="space-y-1">
        <Label htmlFor="cfg-amount">Credit per new person (USD, max ${MAX_SIGNUP_GRANT_USD})</Label>
        <Input
          id="cfg-amount"
          type="number"
          min="0"
          step="0.01"
          value={state.amountUsd}
          onChange={(e) => onChange({ ...state, amountUsd: e.target.value })}
          className="w-40"
        />
        <FieldError message={issues.amountMicro} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="cfg-expires">Expires after (days)</Label>
        <Input
          id="cfg-expires"
          type="number"
          min="1"
          max={MAX_SIGNUP_GRANT_EXPIRES_DAYS}
          step="1"
          value={state.expiresDays}
          onChange={(e) => onChange({ ...state, expiresDays: e.target.value })}
          className="w-40"
        />
        <FieldError message={issues.expiresDays} />
      </div>
      <p className="w-full text-xs text-muted-foreground">
        Changes apply to the next grant only; credit already issued keeps its amount and expiry.
      </p>
    </div>
  );
}

// ── topup_bonus ─────────────────────────────────────────────────────────────

export interface TopupBonusFormState {
  bonusMode: "percent" | "flat";
  bonusPercent: string;
  bonusUsd: string;
  minTopupUsd: string;
  maxBonusUsd: string;
  everyTopup: boolean;
  perUserCapUsd: string;
  expiresDays: string;
}

export function topupFormState(config?: {
  minTopupMicro: number;
  bonusPercent?: number;
  bonusMicro?: number;
  maxBonusMicro?: number;
  everyTopup: boolean;
  perUserCapMicro?: number;
  expiresDays?: number;
}): TopupBonusFormState {
  return {
    bonusMode: config?.bonusMicro !== undefined ? "flat" : "percent",
    bonusPercent: config?.bonusPercent !== undefined ? String(config.bonusPercent) : "",
    bonusUsd: microToUsdInput(config?.bonusMicro),
    minTopupUsd: microToUsdInput(config?.minTopupMicro),
    maxBonusUsd: microToUsdInput(config?.maxBonusMicro),
    everyTopup: config?.everyTopup ?? false,
    perUserCapUsd: microToUsdInput(config?.perUserCapMicro),
    expiresDays: config?.expiresDays !== undefined ? String(config.expiresDays) : "",
  };
}

export function buildTopupConfig(f: TopupBonusFormState): Record<string, unknown> {
  const minTopupMicro = usdToMicro(f.minTopupUsd);
  const bonusPercent = f.bonusMode === "percent" ? intOrUndefined(f.bonusPercent) : undefined;
  const bonusMicro = f.bonusMode === "flat" ? usdToMicro(f.bonusUsd) : undefined;
  const maxBonusMicro = f.bonusMode === "percent" ? usdToMicro(f.maxBonusUsd) : undefined;
  const perUserCapMicro = usdToMicro(f.perUserCapUsd);
  const expiresDays = intOrUndefined(f.expiresDays);
  return {
    ...(minTopupMicro !== undefined ? { minTopupMicro } : {}),
    ...(bonusPercent !== undefined ? { bonusPercent } : {}),
    ...(bonusMicro !== undefined ? { bonusMicro } : {}),
    ...(maxBonusMicro !== undefined ? { maxBonusMicro } : {}),
    everyTopup: f.everyTopup,
    ...(perUserCapMicro !== undefined ? { perUserCapMicro } : {}),
    ...(expiresDays !== undefined ? { expiresDays } : {}),
  };
}

export function validateTopupConfig(f: TopupBonusFormState): Record<string, string> | null {
  const parsed = TopupBonusConfigSchema.safeParse(buildTopupConfig(f));
  return parsed.success ? null : issueMap(parsed.error);
}

export function TopupBonusFields({
  state,
  onChange,
  issues,
}: {
  state: TopupBonusFormState;
  onChange: (next: TopupBonusFormState) => void;
  issues: Record<string, string>;
}) {
  // The percent-XOR-flat refine is structurally unviolable here: the radio
  // decides which field is even sent. An empty chosen field still surfaces the
  // refine's own message (path []), shown as the root error by the caller.
  return (
    <div className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Bonus</legend>
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex items-center gap-4 pb-2">
            <label className="flex items-center gap-1.5 text-sm">
              <input
                type="radio"
                name="bonus-mode"
                checked={state.bonusMode === "percent"}
                onChange={() => onChange({ ...state, bonusMode: "percent" })}
              />
              Percent of top-up
            </label>
            <label className="flex items-center gap-1.5 text-sm">
              <input
                type="radio"
                name="bonus-mode"
                checked={state.bonusMode === "flat"}
                onChange={() => onChange({ ...state, bonusMode: "flat" })}
              />
              Flat amount
            </label>
          </div>
          {state.bonusMode === "percent" ? (
            <>
              <div className="space-y-1">
                <Label htmlFor="cfg-percent">Bonus %</Label>
                <Input
                  id="cfg-percent"
                  type="number"
                  min="1"
                  max="100"
                  step="1"
                  value={state.bonusPercent}
                  onChange={(e) => onChange({ ...state, bonusPercent: e.target.value })}
                  className="w-24"
                />
                <FieldError message={issues.bonusPercent} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="cfg-maxbonus">Max bonus (USD, optional)</Label>
                <Input
                  id="cfg-maxbonus"
                  type="number"
                  min="0"
                  step="0.01"
                  value={state.maxBonusUsd}
                  onChange={(e) => onChange({ ...state, maxBonusUsd: e.target.value })}
                  placeholder="uncapped"
                  className="w-36"
                />
                <FieldError message={issues.maxBonusMicro} />
              </div>
            </>
          ) : (
            <div className="space-y-1">
              <Label htmlFor="cfg-flat">Bonus amount (USD)</Label>
              <Input
                id="cfg-flat"
                type="number"
                min="0"
                step="0.01"
                value={state.bonusUsd}
                onChange={(e) => onChange({ ...state, bonusUsd: e.target.value })}
                className="w-36"
              />
              <FieldError message={issues.bonusMicro} />
            </div>
          )}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-4">
        <div className="space-y-1">
          <Label htmlFor="cfg-mintopup">Minimum top-up (USD)</Label>
          <Input
            id="cfg-mintopup"
            type="number"
            min="0"
            step="0.01"
            value={state.minTopupUsd}
            onChange={(e) => onChange({ ...state, minTopupUsd: e.target.value })}
            placeholder="0 — any top-up"
            className="w-36"
          />
          <FieldError message={issues.minTopupMicro} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="cfg-percap">Per-user cap (USD, optional)</Label>
          <Input
            id="cfg-percap"
            type="number"
            min="0"
            step="0.01"
            value={state.perUserCapUsd}
            onChange={(e) => onChange({ ...state, perUserCapUsd: e.target.value })}
            placeholder="uncapped"
            className="w-36"
          />
          <FieldError message={issues.perUserCapMicro} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="cfg-bexpires">Grant expires after (days, optional)</Label>
          <Input
            id="cfg-bexpires"
            type="number"
            min="1"
            step="1"
            value={state.expiresDays}
            onChange={(e) => onChange({ ...state, expiresDays: e.target.value })}
            placeholder="never"
            className="w-40"
          />
          <FieldError message={issues.expiresDays} />
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={state.everyTopup}
          onChange={(e) => onChange({ ...state, everyTopup: e.target.checked })}
        />
        Apply to every qualifying top-up (unchecked: first top-up only, per user)
      </label>
    </div>
  );
}
