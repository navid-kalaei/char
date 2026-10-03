// The nightly host-health sweep — the QUALITY half of provider selection that
// OpenRouter cannot delegate (provider-selection.md §7/§10; plan 2026-09-06
// Phase 3). OpenRouter's own quality routing ("Exacto") scores tool-call JSON
// validity; ours scores what our users feel: empty replies, refusals, cut-offs,
// the empty-stream retry firing, and first-byte latency — per (model, backend,
// serving host), from `usage_event` over the trailing window.
//
// Shape copied from realized-margin-watch.ts: a PURE core (`findHostOutliers`,
// unit-tested case by case), an exported SQL loader (executed by the DB suite —
// fragility rule 15), and a never-throwing runner with the GUARDRAILS that make
// automatic action safe:
//   • a host the operator PINNED (`order` / `only`) is never quarantined — it
//     alerts instead (a pin is a human decision, the sweep may only narrow);
//   • after the quarantine ≥ MIN_ELIGIBLE_AFTER hosts must remain eligible under
//     the backend's routing, judged against the LIVE roster;
//   • at most MAX_ACTIVE_PER_BACKEND active per backend; a quarantine expires
//     (QUARANTINE_DAYS); a host a person released is left alone for a day;
//   • every change is a `host-health-*` anomaly → container log + Discord, with
//     the revert command in the payload.
// Detection is Exacto's shape — a host is an outlier relative to its PEERS on
// the same model (the OTHER hosts' median + MAD_MULT × MAD, leave-one-out so a
// host never shifts its own baseline) AND past an absolute floor AND at least a
// minimum gap above the peers (a MAD of 0 — identical peers — would otherwise
// make any difference infinite), so a model where every host is slow flags
// nobody, and a host that is merely a bit slower than a very fast sibling
// flags nobody either.

import { sql } from "drizzle-orm";
import { db } from "@/db/index";
import { getCredentialFrom, loadCharConfig, type CharConfig } from "@/lib/billing/char-catalog";
import { MANAGED_SOURCE } from "@/lib/connection/providers";
import { fetchEndpoints, type EndpointsResult } from "@/lib/inference/openrouter-endpoints";
import {
  listActiveQuarantines,
  MAX_ACTIVE_PER_BACKEND,
  QUARANTINE_DAYS,
  quarantineHost,
  quarantinedByBackend,
  quarantineKey,
  recentlyReleased,
} from "@/lib/inference/host-quarantine";
import { bareSlug, deriveRouting, eligibleHosts } from "@/lib/inference/routing-policy";
import { alertPaymentAnomaly } from "@/lib/report-error";

/** Trailing window, in days — the same 7 the margin sweep uses. */
export const HOST_HEALTH_WINDOW_DAYS = 7;
/** A host with fewer samples is "insufficient data", never acted on. */
export const MIN_SAMPLES = 30;
/** Peers-relative outlier threshold: value > median + MAD_MULT × MAD. */
export const MAD_MULT = 3;
/** Absolute floors — a metric must be BAD, not just worse than a great peer. */
export const EMPTY_RATE_FLOOR = 0.05;
export const CONTENT_FILTER_RATE_FLOOR = 0.02;
export const LENGTH_RATE_FLOOR = 0.1;
export const RETRY_RATE_FLOOR = 0.05;
/** p90 TTFT must be at least this × the peers' median to count. */
export const TTFT_RATIO_FLOOR = 2;
/** p90 wall-clock duration must be at least this × the peers' median. Higher
 *  than TTFT's because a host's duration mix includes the reply length it was
 *  dealt. The case this exists for was 6×: glm-5.2 on Together/DigitalOcean at
 *  a 55 s p90 against Friendli's 9 s, running every creator-build stage into
 *  its timeout — and a timed-out call writes no row, non-stream calls carry
 *  no TTFT, and the retry mark lands on the FALLBACK host's row, so the four
 *  metrics above read the host as healthy (2026-10-01,
 *  docs/operations/creator-build-together-host-2026-10-01.md). */
export const DURATION_RATIO_FLOOR = 3;
/** Hosts that must remain eligible AFTER a quarantine (P1: two hosts, always). */
export const MIN_ELIGIBLE_AFTER = 2;

/** One (model, backend, host) row over the window — the SQL's output. */
export interface HostHealthRow {
  model: string;
  backendModel: string;
  host: string;
  n: number;
  emptyRate: number;
  lengthRate: number;
  contentFilterRate: number;
  retryRate: number;
  /** p90 first-byte latency, ms; null when no row carried one. */
  ttftP90Ms: number | null;
  /** p90 wall-clock call duration, ms; null when no row carried one. */
  durationP90Ms: number | null;
}

export const HOST_METRICS = ["emptyRate", "contentFilterRate", "lengthRate", "retryRate", "ttftP90Ms", "durationP90Ms"] as const;
export type HostMetric = (typeof HOST_METRICS)[number];

export interface OutlierReason {
  metric: HostMetric;
  value: number;
  median: number;
  mad: number;
}

export interface HostOutlier {
  model: string;
  backendModel: string;
  host: string;
  n: number;
  reasons: OutlierReason[];
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
}

/** The absolute floor per metric — a rate, or (TTFT) a multiple of the peers'
 *  median. Doubles as the MINIMUM GAP above the peers' median a rate must show:
 *  with identical peers MAD is 0 and any difference would otherwise be infinite
 *  in MAD terms. */
function floorFor(metric: HostMetric, med: number): number {
  switch (metric) {
    case "emptyRate":
      return EMPTY_RATE_FLOOR;
    case "contentFilterRate":
      return CONTENT_FILTER_RATE_FLOOR;
    case "lengthRate":
      return LENGTH_RATE_FLOOR;
    case "retryRate":
      return RETRY_RATE_FLOOR;
    case "ttftP90Ms":
      return med * TTFT_RATIO_FLOOR;
    case "durationP90Ms":
      return med * DURATION_RATIO_FLOOR;
    default: {
      const never: never = metric;
      return never;
    }
  }
}

/** The two latency metrics are judged as a RATIO to the peers' median (a p90 in
 *  ms has no absolute floor that fits every model); the rates have a fixed one. */
const RATIO_METRICS: ReadonlySet<HostMetric> = new Set(["ttftP90Ms", "durationP90Ms"]);

function metricValue(h: HostHealthRow, metric: HostMetric): number | null {
  return h[metric];
}

/** Is `value` an outlier against its peers' values on this metric? */
export function isOutlier(metric: HostMetric, value: number, peers: readonly number[]): boolean {
  if (peers.length === 0) return false;
  const med = median([...peers]);
  const mad = median(peers.map((v) => Math.abs(v - med)));
  const floor = floorFor(metric, med);
  // 1e-9: `0.12 + 3 × 0.02` is 0.17999999999999997 in binary; a value AT the
  // threshold is not over it.
  const over = value > med + MAD_MULT * mad + 1e-9;
  if (RATIO_METRICS.has(metric)) return med > 0 && over && value >= floor;
  return over && value >= floor && value - med >= floor;
}

/**
 * The pure core. Per (model, backend), among hosts with ≥ MIN_SAMPLES, a host
 * is an outlier on a metric when it exceeds the peers' median + MAD_MULT × MAD
 * AND the metric's absolute floor. One host has no peers and is never flagged.
 */
export function findHostOutliers(rows: readonly HostHealthRow[]): HostOutlier[] {
  const groups = new Map<string, HostHealthRow[]>();
  for (const r of rows) {
    if (r.n < MIN_SAMPLES) continue;
    const key = `${r.model}\u0000${r.backendModel}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out: HostOutlier[] = [];
  for (const hosts of groups.values()) {
    if (hosts.length < 2) continue;
    for (const metric of HOST_METRICS) {
      for (const h of hosts) {
        const v = metricValue(h, metric);
        if (v == null) continue;
        // Leave-one-out: the judged host is not part of its own baseline.
        const peers = hosts.filter((o) => o !== h).map((o) => metricValue(o, metric)).filter((x): x is number => x != null);
        if (!isOutlier(metric, v, peers)) continue;
        const med = median(peers);
        const mad = median(peers.map((x) => Math.abs(x - med)));
        const existing = out.find((o) => o.model === h.model && o.backendModel === h.backendModel && o.host === h.host);
        const reason = { metric, value: v, median: med, mad };
        if (existing) existing.reasons.push(reason);
        else out.push({ model: h.model, backendModel: h.backendModel, host: h.host, n: h.n, reasons: [reason] });
      }
    }
  }
  return out.sort((a, b) => b.reasons.length - a.reasons.length || a.host.localeCompare(b.host));
}

/**
 * The window's per-host rows over MANAGED chat + task turns that named a host.
 * Exported so the DB suite executes the real SQL. `provider = 'char'` keeps BYOK
 * out (their hosts are theirs); `served_host IS NOT NULL` keeps unattributed
 * turns out. A (model, backend) pair is the group; the host is the row.
 */
export async function loadHostHealthRows(): Promise<HostHealthRow[]> {
  // ponytail: seq scan by design — once a day over a 7-day window; measured
  // with `npm run db:explain -- --table usage_event --rows 200000`.
  const { rows } = await db.execute<{
    model: string;
    backend_model: string | null;
    host: string;
    n: string;
    empties: string;
    lengths: string;
    filtered: string;
    retries: string;
    ttft_p90: string | null;
    duration_p90: string | null;
  }>(
    sql`SELECT model,
               served_model AS backend_model,
               served_host AS host,
               COUNT(*) AS n,
               COUNT(*) FILTER (WHERE completion_tokens = 0) AS empties,
               COUNT(*) FILTER (WHERE finish_reason = 'length') AS lengths,
               COUNT(*) FILTER (WHERE finish_reason = 'content_filter') AS filtered,
               COUNT(*) FILTER (WHERE attempts > 1) AS retries,
               percentile_cont(0.9) WITHIN GROUP (ORDER BY ttft_ms) AS ttft_p90,
               percentile_cont(0.9) WITHIN GROUP (ORDER BY generation_duration_ms) AS duration_p90
          FROM usage_event
         WHERE provider = ${MANAGED_SOURCE}
           AND served_host IS NOT NULL
           AND kind IN ('chat', 'task')
           AND created_at > now() - make_interval(days => ${HOST_HEALTH_WINDOW_DAYS})
         GROUP BY 1, 2, 3`
  );
  return rows.map((r) => {
    const n = Number(r.n);
    return {
      model: r.model,
      backendModel: r.backend_model ?? "",
      host: r.host,
      n,
      emptyRate: n ? Number(r.empties) / n : 0,
      lengthRate: n ? Number(r.lengths) / n : 0,
      contentFilterRate: n ? Number(r.filtered) / n : 0,
      retryRate: n ? Number(r.retries) / n : 0,
      ttftP90Ms: r.ttft_p90 == null ? null : Number(r.ttft_p90),
      durationP90Ms: r.duration_p90 == null ? null : Number(r.duration_p90),
    };
  });
}

export type SkipReason = "pinned" | "already_active" | "recently_released" | "max_active" | "min_eligible" | "no_backend" | "roster_unreadable";

export interface HostHealthSweepResult {
  /** False when the sweep itself failed — never read "0 outliers" from a failed sweep as health. */
  ok: boolean;
  hosts: number;
  outliers: HostOutlier[];
  quarantined: { model: string; backendModel: string; host: string; id: string }[];
  skipped: { model: string; backendModel: string; host: string; reason: SkipReason }[];
}

export interface SweepDeps {
  /** Injectable for the DB suite — the live roster read the guardrail needs. */
  endpoints?: (backendModel: string, apiKey: string | null) => Promise<EndpointsResult>;
  /** Injectable catalog (defaults to the loaded one). */
  config?: CharConfig | null;
}

/** The revert a human runs — carried in every quarantine alert. */
export function releaseCommand(id: string): string {
  return `npm run host:quarantine -- --release ${id}`;
}

/**
 * One sweep. Read-only until a guardrail-cleared outlier is quarantined.
 * Never throws (a background sweep that throws takes its tick down with it).
 */
export async function runHostHealthSweep(deps: SweepDeps = {}): Promise<HostHealthSweepResult> {
  const result: HostHealthSweepResult = { ok: true, hosts: 0, outliers: [], quarantined: [], skipped: [] };
  try {
    const rows = await loadHostHealthRows();
    result.hosts = rows.length;
    const outliers = findHostOutliers(rows);
    result.outliers = outliers;
    if (outliers.length === 0) return result;

    const cfg = deps.config === undefined ? await loadCharConfig() : deps.config;
    const activeRows = await listActiveQuarantines();
    const activeBy = quarantinedByBackend(activeRows);
    const fetchRoster = deps.endpoints ?? ((m, key) => fetchEndpoints(m, { apiKey: key }));
    const rosterCache = new Map<string, EndpointsResult>();

    for (const o of outliers) {
      const model = cfg?.catalog.find((m) => m.id === o.model);
      const backend = model?.backends.find((b) => b.model === o.backendModel);
      const skip = (reason: SkipReason) => result.skipped.push({ model: o.model, backendModel: o.backendModel, host: o.host, reason });
      if (!cfg || !model || !backend) {
        skip("no_backend");
        continue;
      }
      const slug = bareSlug(o.host);
      const pinned = [...(backend.providerPrefs?.order ?? []), ...(backend.providerPrefs?.only ?? [])].map(bareSlug);
      if (pinned.includes(slug)) {
        // A pin is a human decision; the sweep only narrows. Say it loudly.
        alertPaymentAnomaly("host-health-pinned-host-bad", {
          model: o.model,
          host: slug,
          backend: o.backendModel,
          n: o.n,
          reasons: o.reasons,
          remedy: "the host is PINNED in the catalog — re-run docs/operations/provider-selection.md §8 and repin, or drop the pin",
        });
        skip("pinned");
        continue;
      }
      const key = quarantineKey(o.model, o.backendModel);
      const already = activeBy.get(key) ?? [];
      if (already.includes(slug)) {
        skip("already_active");
        continue;
      }
      if (already.length >= MAX_ACTIVE_PER_BACKEND) {
        alertPaymentAnomaly("host-health-guardrail-max-active", {
          model: o.model,
          host: slug,
          backend: o.backendModel,
          active: already,
          remedy: `${MAX_ACTIVE_PER_BACKEND} hosts already quarantined on this backend — this is a bad MODEL, not a bad host; re-run provider-selection.md §8`,
        });
        skip("max_active");
        continue;
      }
      if (await recentlyReleased(o.model, o.backendModel, slug)) {
        skip("recently_released");
        continue;
      }
      // Guardrail: the roster after this quarantine must still carry ≥ 2
      // eligible hosts under the backend's routing.
      let roster = rosterCache.get(o.backendModel);
      if (!roster) {
        let apiKey: string | null = null;
        try {
          apiKey = getCredentialFrom(cfg, backend.credential).apiKey;
        } catch {
          /* unresolvable credential → unauthenticated roster read */
        }
        roster = await fetchRoster(o.backendModel, apiKey);
        rosterCache.set(o.backendModel, roster);
      }
      if (!roster.ok) {
        alertPaymentAnomaly("host-health-guardrail-roster", {
          model: o.model,
          host: slug,
          backend: o.backendModel,
          error: roster.error,
          remedy: "could not read the OpenRouter roster, so the ≥2-eligible guardrail could not be checked — nothing quarantined",
        });
        skip("roster_unreadable");
        continue;
      }
      const routingAfter = deriveRouting({
        declared: backend.providerPrefs,
        estimate: model.price,
        quarantined: [...already, slug],
      });
      const { eligible } = eligibleHosts(roster.endpoints, routingAfter, {
        shape: "chat",
        model: { reasoning: model.reasoning, contextWindow: model.contextWindow },
      });
      if (eligible.length < MIN_ELIGIBLE_AFTER) {
        alertPaymentAnomaly("host-health-guardrail-min-hosts", {
          model: o.model,
          host: slug,
          backend: o.backendModel,
          eligibleAfter: eligible.map((h) => h.tag),
          reasons: o.reasons,
          remedy: `quarantining would leave ${eligible.length} eligible host(s) (< ${MIN_ELIGIBLE_AFTER}) — left in routing; a human decides (provider-selection.md §8)`,
        });
        skip("min_eligible");
        continue;
      }
      const { row, created } = await quarantineHost({
        modelId: o.model,
        backendModel: o.backendModel,
        host: slug,
        reason: { n: o.n, reasons: o.reasons, windowDays: HOST_HEALTH_WINDOW_DAYS, eligibleAfter: eligible.map((h) => h.tag) },
      });
      if (!created) {
        skip("already_active");
        continue;
      }
      activeBy.set(key, [...already, slug]);
      result.quarantined.push({ model: o.model, backendModel: o.backendModel, host: slug, id: row.id });
      alertPaymentAnomaly("host-health-quarantined", {
        model: o.model,
        host: slug,
        backend: o.backendModel,
        n: o.n,
        reasons: o.reasons,
        expiresAt: row.expiresAt,
        eligibleAfter: eligible.map((h) => h.tag),
        remedy: `quarantined for ${QUARANTINE_DAYS} d — revert: ${releaseCommand(row.id)}`,
      });
    }
    return result;
  } catch (err) {
    console.error("[host-health] sweep failed (will retry next tick):", err);
    return { ...result, ok: false };
  }
}
