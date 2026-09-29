"use client";

// Who redeemed, when, how much, remaining, expiry — paginated, newest first.
// A failed page load is its OWN rendered state (rule 13): the previous page
// stays on screen with a destructive error line, never an empty table.

import * as React from "react";
import { Button } from "@/components/ui/button";
import { apiGet } from "@/lib/api-client";
import { formatRelativeTime } from "@/lib/relative-time";
import type { RedemptionsResponse } from "@/app/api/admin/promo/campaigns/[id]/redemptions/route";
import { REDEMPTIONS_PAGE_SIZE as PAGE_SIZE } from "../constants";
import { CAMPAIGN_KIND_LABEL, fmtDate, usdFromMicro } from "../promo-ui";
import type { PromoCampaignKind } from "@/lib/billing/promo/promo-config";
import { adminPromoRedemptionsApi } from "@/lib/api-urls";

export function RedemptionsPanel({
  campaignId,
  kind,
  first,
}: {
  campaignId: string;
  /** Labels a code-less redemption by what granted it — every one used to
   *  read "Top-up bonus", the studio free grant included (VT-074). */
  kind: PromoCampaignKind;
  first: RedemptionsResponse;
}) {
  const [page, setPage] = React.useState(first);
  const [offset, setOffset] = React.useState(0);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function goTo(nextOffset: number) {
    setBusy(true);
    setError(null);
    try {
      const data = await apiGet<RedemptionsResponse>(
        // The placeholders were LITERAL text (missing ${}), so the route's
        // QuerySchema fell back to page 1 on every "Next" — paging never moved.
        `${adminPromoRedemptionsApi(campaignId)}?limit=${PAGE_SIZE}&offset=${nextOffset}`
      );
      setPage(data);
      setOffset(nextOffset);
    } catch {
      setError("Couldn't load redemptions — the list below may be stale.");
    } finally {
      setBusy(false);
    }
  }

  const from = page.total === 0 ? 0 : offset + 1;
  const to = Math.min(offset + page.redemptions.length, page.total);

  return (
    <section className="space-y-3 rounded-xl border bg-card p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Redemptions</h2>
        {page.total > PAGE_SIZE ? (
          <div className="flex items-center gap-2 text-sm">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || offset === 0}
              onClick={() => void goTo(Math.max(0, offset - PAGE_SIZE))}
            >
              ← Prev
            </Button>
            <span className="tabular-nums text-muted-foreground">
              {from}–{to} of {page.total}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || offset + PAGE_SIZE >= page.total}
              onClick={() => void goTo(offset + PAGE_SIZE)}
            >
              Next →
            </Button>
          </div>
        ) : null}
      </div>

      {error ? (
        <p className="text-sm text-destructive" role="alert">
          ✗ {error}
        </p>
      ) : null}

      {page.redemptions.length === 0 ? (
        <p className="text-sm text-muted-foreground">No redemptions yet.</p>
      ) : (
        // 560px, not 720: the panel is ~630px wide on a 744px tablet, and a
        // 720px floor pushed WHEN past its edge (VT-082). Admin supports
        // tablet, not phones (owner, 2026-09-29), where this still scrolls.
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Who</th>
                <th className="px-3 py-2 font-medium">Source</th>
                <th className="px-3 py-2 text-right font-medium">Amount</th>
                <th className="px-3 py-2 text-right font-medium">Remaining</th>
                <th className="px-3 py-2 font-medium">Expires</th>
                <th className="px-3 py-2 font-medium">When</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {page.redemptions.map((r) => (
                <tr key={r.id} className="hover:bg-muted/20">
                  <td className="max-w-44 truncate px-3 py-2" title={r.email ?? r.userId}>
                    {r.email ?? <span className="font-mono text-xs">{r.userId}</span>}
                  </td>
                  <td className="px-3 py-2">
                    {r.code !== null ? (
                      <span className="font-mono text-xs">{r.code}</span>
                    ) : (
                      <span className="text-muted-foreground">{CAMPAIGN_KIND_LABEL[kind]}</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {usdFromMicro(r.amountMicro)}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {usdFromMicro(r.remainingMicro)}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{fmtDate(r.expiresAt)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-muted-foreground" suppressHydrationWarning>
                    {formatRelativeTime(new Date(r.createdAt).getTime())}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
