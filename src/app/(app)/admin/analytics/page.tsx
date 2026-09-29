import Link from "next/link";
import { requireAdmin } from "@/lib/auth/current-user";
import { MS_PER_DAY, displayNowMs } from "@/lib/now";
import {
  getOverview,
  memoryMaintenance,
  topCharacters,
  modelUsage,
  modelPerCharacter,
  initialModel,
  midChatSwitches,
  demographicsPerCharacter,
  dailySeries,
  chatRunStats,
  imageGenerationStats,
  imageDailySeries,
  imageModelCounts,
  imageSpend,
  imageReserveOutcomes,
  topImageCharacters,
  buildLatencyStats,
  buildStageLatency,
  buildOutcomes,
  buildsDailySeries,
  type Range,
  rangeDays,
} from "@/lib/analytics/admin-analytics";
import { IMAGE_SCREEN_VERDICTS } from "@/lib/community/types";
import {
  behavioralOverview,
  memoryExtractionStats,
  topPages,
  resumeVsNew,
  openStats,
  visitorsPerDay,
} from "@/lib/analytics/analytics-events";
import {
  promptVersionStats,
  promptFunnel,
  type PromptVersionStats,
} from "@/lib/analytics/prompt-analytics";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { qs } from "./ui";
import {
  Card,
  StatCard,
  BarList,
  Breakdown,
  LineChart,
  fillDailySeries,
  StackedBar,
  fmtNum,
  fmtUsd,
  fmtDuration,
} from "./charts";

/** µUSD → "$0.0012". Mean per-call cost is tiny, so show more precision than fmtUsd. */
const fmtMicroUsd = (micro: number | null): string =>
  micro == null ? "—" : `$${(micro / MICRO_PER_USD).toFixed(4)}`;

/** 0..1 → "42%" (rounded). */
const fmtPct = (n: number): string => `${Math.round(n * 100)}%`;

/** "View all →" link for a digest card header. */
function ViewAll({ href }: { href: string }) {
  return (
    <Link href={href} className="shrink-0 text-xs text-primary hover:underline">
      View all →
    </Link>
  );
}

export const dynamic = "force-dynamic";

const RANGES = [
  { key: "7d", label: "7 days", days: 7 },
  { key: "30d", label: "30 days", days: 30 },
  { key: "90d", label: "90 days", days: 90 },
  { key: "all", label: "All time", days: null as number | null },
];

// Sub-tabs keep the dashboard from becoming one overwhelming wall: a tight
// digest first, with detail one click away. Each tab fetches only its own data.
const TABS = [
  { key: "overview", label: "Overview" },
  { key: "engagement", label: "Engagement" },
  { key: "characters", label: "Characters" },
  { key: "models", label: "Models" },
  { key: "prompts", label: "Prompts" },
  { key: "images", label: "Images" },
  { key: "builds", label: "Builds" },
];

const PALETTE = [
  "bg-primary/70",
  "bg-blue-500",
  "bg-pink-500",
  "bg-amber-500",
  "bg-emerald-500",
  "bg-violet-500",
  "bg-rose-500",
  "bg-muted-foreground/40",
];
const AGE_ORDER = ["<18", "18-24", "25-34", "35-44", "45+", "unknown"];

function firstParam(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

const Grid = ({ children }: { children: React.ReactNode }) => (
  <div className="grid gap-4 lg:grid-cols-2">{children}</div>
);

// ── Tabs ──────────────────────────────────────────────────────────────────────

async function OverviewTab({ range }: { range: Range }) {
  const [ov, beh, daily, chars, mem, memStats] = await Promise.all([
    getOverview(range),
    behavioralOverview(range),
    dailySeries(range),
    topCharacters(range, 5),
    memoryMaintenance(range),
    memoryExtractionStats(range),
  ]);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard label="Users" value={fmtNum(ov.totalUsers)} sub={`${ov.activeUsers} active`} />
        <StatCard label="Visitors" value={fmtNum(beh.visitors)} sub="in range" />
        <StatCard label="Chats" value={fmtNum(ov.totalChats)} />
        <StatCard label="Messages" value={fmtNum(ov.totalMessages)} />
        <StatCard
          label="Tokens"
          value={fmtNum(ov.tokensIn + ov.tokensOut)}
          sub={`${fmtNum(ov.tokensIn)} in · ${fmtNum(ov.tokensOut)} out${
            ov.tokensCached > 0 && ov.tokensIn > 0
              ? ` · ${Math.round((ov.tokensCached / ov.tokensIn) * 100)}% cached`
              : ""
          }`}
        />
        {/* NOT revenue, and not "what char spent": usage_event covers EVERY
            inference — a managed row carries char's provider COGS, a BYOK row
            carries the user's own spend (money char never touched). char's
            actual revenue is the wallet-ledger debit on Admin → Billing, which
            is managed-only. The two structurally never match; the gap tracks
            BYOK adoption. See docs/architecture/payments-billing.md. */}
        <StatCard
          label="Inference cost (est.)"
          value={fmtUsd(ov.costUsd)}
          sub={
            // Test spend is marked, not hidden: it is INSIDE the total (real
            // platform spend), and this line names how much of it was tests.
            ov.testRuns > 0
              ? `incl. ${fmtUsd(ov.testCostUsd)} prompt-test cost (${fmtNum(ov.testRuns)} playground runs)`
              : "all traffic: managed COGS + BYOK — not char revenue, see Billing"
          }
        />
      </div>
      <Grid>
        <Card title="Active users" subtitle="Distinct users with activity per day">
          <LineChart points={fillDailySeries(daily.map((d) => ({ day: d.day, value: d.activeUsers })), rangeDays(range))} />
        </Card>
        <Card title="Top characters" subtitle="By inferences in range">
          <BarList
            items={chars.map((c) => ({
              label: c.character,
              value: c.requests,
              note: `${c.users} ${c.users === 1 ? "user" : "users"}`,
            }))}
          />
        </Card>
      </Grid>
      <Grid>
        <Card
          title="Memory maintenance"
          subtitle="Summariser + extractor, metered together (Concern 6)"
        >
          <div className="mb-3 flex items-baseline gap-2">
            <span className="text-2xl font-semibold tabular-nums">{fmtUsd(mem.costPerTurn)}</span>
            <span className="text-xs text-muted-foreground">
              / turn · {fmtUsd(mem.memoryCostUsd)} over {fmtNum(mem.turns)} turns
            </span>
          </div>
          <BarList
            emptyLabel="No memory activity in range"
            items={[
              {
                label: "Summariser",
                value: mem.summaryCostUsd,
                display: fmtUsd(mem.summaryCostUsd),
                note: `${fmtNum(mem.summaryCalls)} calls`,
              },
              {
                label: "Extractor",
                value: mem.extractionCostUsd,
                display: fmtUsd(mem.extractionCostUsd),
                note: `${fmtNum(mem.extractionCalls)} calls`,
              },
            ].filter((i) => mem.summaryCalls + mem.extractionCalls > 0)}
          />
        </Card>
        <Card
          title="Extraction health"
          subtitle="Structured-output adoption + model refusal rate (gap-8)"
        >
          {memStats.attempts === 0 ? (
            <p className="text-sm text-muted-foreground">No extraction attempts in range</p>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <StatCard
                  label="Structured"
                  value={fmtPct(memStats.structuredAdoption)}
                  sub={`${fmtNum(memStats.structured)} of ${fmtNum(memStats.attempts)}`}
                />
                <StatCard
                  label="Refusal rate"
                  value={fmtPct(memStats.refusalRate)}
                  sub={`${fmtNum(memStats.refusals)} content_filter`}
                />
              </div>
              <Breakdown
                total={memStats.attempts}
                items={[
                  { label: "extracted", value: memStats.extracted },
                  { label: "empty", value: memStats.empty },
                  { label: "failed", value: memStats.failed },
                ]}
              />
            </div>
          )}
        </Card>
      </Grid>
    </div>
  );
}

async function EngagementTab({ range }: { range: Range }) {
  const [beh, opens, resumes, pages, visitDays, runs] = await Promise.all([
    behavioralOverview(range),
    openStats(range),
    resumeVsNew(range),
    topPages(range),
    visitorsPerDay(range),
    chatRunStats(),
  ]);
  const resumeCount = resumes.find((r) => r.mode === "resume")?.count ?? 0;
  const newCount = resumes.find((r) => r.mode === "new")?.count ?? 0;
  return (
    <div className="space-y-4">
      {!beh.hasData && (
        <p className="rounded-lg border border-dashed bg-muted/20 px-4 py-3 text-sm text-muted-foreground">
          Behavioral data accrues as users browse — page views, visits, and resume-vs-new fill in
          from here.
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <StatCard label="Visitors" value={fmtNum(beh.visitors)} sub="distinct" />
        <StatCard label="Page views" value={fmtNum(beh.pageViews)} />
        <StatCard label="Character opens" value={fmtNum(opens.characterOpens)} sub={`${opens.distinctCharacters} distinct`} />
        <StatCard label="Chats started" value={fmtNum(opens.chatsStarted)} />
        <StatCard
          label="Resume / new"
          value={`${resumeCount} / ${newCount}`}
          sub={resumeCount + newCount > 0 ? `${Math.round((resumeCount / (resumeCount + newCount)) * 100)}% resumed` : "—"}
        />
      </div>
      <Grid>
        <Card title="Top pages" subtitle="Most-viewed routes in range">
          <BarList
            items={pages.map((p) => ({
              label: p.path,
              value: p.views,
              note: `${p.visitors} ${p.visitors === 1 ? "visitor" : "visitors"}`,
            }))}
            emptyLabel="No page views yet"
          />
        </Card>
        <Card title="Visitors over time" subtitle="Distinct visitors per day">
          <LineChart points={fillDailySeries(visitDays.map((d) => ({ day: d.day, value: d.visitors })), rangeDays(range))} />
        </Card>
        <Card title="Chat-run duration" subtitle={`${runs.count} chats with ≥2 messages`} className="lg:col-span-2">
          <BarList
            items={runs.buckets.map((b) => ({ label: b.label, value: b.count, display: `${b.count}` }))}
            emptyLabel="No chats yet"
          />
        </Card>
      </Grid>
    </div>
  );
}

async function CharactersTab({ range, rangeKey }: { range: Range; rangeKey: string }) {
  const [chars, modelChar, demoCells] = await Promise.all([
    topCharacters(range, 5),
    modelPerCharacter(range, 6),
    demographicsPerCharacter(range),
  ]);
  const charHref = (c: string) => qs(`/admin/analytics/characters/${encodeURIComponent(c)}`, { range: rangeKey });

  const demoByChar = new Map<
    string,
    { gender: Map<string, number>; age: Map<string, number>; total: number }
  >();
  for (const cell of demoCells) {
    const e = demoByChar.get(cell.character) ?? { gender: new Map(), age: new Map(), total: 0 };
    e.gender.set(cell.gender, (e.gender.get(cell.gender) ?? 0) + cell.users);
    e.age.set(cell.ageBucket, (e.age.get(cell.ageBucket) ?? 0) + cell.users);
    e.total += cell.users;
    demoByChar.set(cell.character, e);
  }
  const topDemo = [...demoByChar.entries()].sort((a, b) => b[1].total - a[1].total).slice(0, 6);
  const genderKeys = [...new Set(demoCells.map((c) => c.gender))];

  return (
    <div className="space-y-4">
      <Grid>
        <Card
          title="Top characters"
          subtitle="By inferences in range"
          action={<ViewAll href={qs("/admin/analytics/characters", { range: rangeKey })} />}
        >
          <BarList
            items={chars.map((c) => ({
              label: c.character,
              value: c.requests,
              note: `${c.users} ${c.users === 1 ? "user" : "users"}`,
              href: charHref(c.character),
            }))}
          />
        </Card>
        <Card title="Top model per character" subtitle="Dominant model each character runs on">
          {modelChar.length === 0 ? (
            <p className="text-sm text-muted-foreground">No data</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {modelChar.map((m) => (
                <li key={m.character} className="flex items-center justify-between gap-2">
                  <Link href={charHref(m.character)} className="truncate text-primary hover:underline">
                    {m.character}
                  </Link>
                  <span className="shrink-0 text-muted-foreground">
                    {m.topModel}
                    <span className="ml-1 text-xs text-muted-foreground/70">
                      {Math.round((m.topModelRequests / m.totalRequests) * 100)}%
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </Grid>
      <Card
        title="Audience by character"
        subtitle="Gender & age of users interacting with each character"
        action={<ViewAll href={qs("/admin/analytics/characters", { range: rangeKey })} />}
      >
        {topDemo.length === 0 ? (
          <p className="text-sm text-muted-foreground">No demographic data in range</p>
        ) : (
          <div className="space-y-4">
            {topDemo.map(([character, d]) => {
              const genderSegs = [...d.gender.entries()]
                .sort((a, b) => b[1] - a[1])
                .map(([label, value]) => ({
                  label,
                  value,
                  className: PALETTE[genderKeys.indexOf(label) % PALETTE.length] ?? "",
                }));
              const ageSegs = AGE_ORDER.filter((a) => d.age.has(a)).map((label, i) => ({
                label,
                value: d.age.get(label) ?? 0,
                className: PALETTE[i % PALETTE.length] ?? "",
              }));
              return (
                <div key={character} className="rounded-lg border p-3">
                  <div className="mb-2 flex items-center justify-between gap-2 text-sm">
                    <Link href={charHref(character)} className="truncate font-medium text-primary hover:underline">
                      {character}
                    </Link>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {d.total} {d.total === 1 ? "user" : "users"}
                    </span>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <div className="mb-1 text-xs text-muted-foreground">Gender</div>
                      <StackedBar segments={genderSegs} />
                    </div>
                    <div>
                      <div className="mb-1 text-xs text-muted-foreground">Age</div>
                      <StackedBar segments={ageSegs} />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}

async function ModelsTab({ range, rangeKey }: { range: Range; rangeKey: string }) {
  const [models, initial, switches, daily] = await Promise.all([
    modelUsage(range),
    initialModel(),
    midChatSwitches(range),
    dailySeries(range),
  ]);
  const modelHref = (m: string) => qs(`/admin/analytics/models/${encodeURIComponent(m)}`, { range: rangeKey });
  return (
    <div className="space-y-4">
      <Grid>
        <Card
          title="Model usage"
          subtitle="Inferences · tokens · cost in range"
          action={<ViewAll href={qs("/admin/analytics/models", { range: rangeKey })} />}
        >
          <BarList
            items={models.slice(0, 5).map((m) => ({
              label: m.model,
              value: m.requests,
              display: fmtNum(m.requests),
              note: `${fmtNum(m.tokens)} tok · ${fmtUsd(m.costUsd)}`,
              href: modelHref(m.model),
            }))}
          />
        </Card>
        <Card title="Initial model" subtitle="Each user's first-ever model (all time)">
          <BarList items={initial.map((m) => ({ label: m.model, value: m.requests, display: `${m.requests}`, href: modelHref(m.model) }))} />
        </Card>
        <Card
          title="Mid-chat model switches"
          subtitle={`${switches.chatsWithSwitch} of ${switches.totalChats} chats changed model`}
        >
          {switches.sample.length === 0 ? (
            <p className="text-sm text-muted-foreground">No mid-chat switches in range</p>
          ) : (
            <ul className="space-y-1.5 text-sm">
              {switches.sample.map((s, i) => (
                <li key={i} className="flex items-center justify-between gap-2">
                  <span className="truncate">{s.character}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{s.models.join(" → ")}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Tokens over time" subtitle="Total tokens per day">
          <LineChart points={fillDailySeries(daily.map((d) => ({ day: d.day, value: d.tokensIn + d.tokensOut })), rangeDays(range))} />
        </Card>
      </Grid>
    </div>
  );
}

// One prompt-version's run analytics: outcome distribution, acceptance, mean cost,
// and latency (mean + p95) split by the model that actually answered (R6).
function VersionCard({ v }: { v: PromptVersionStats }) {
  const o = v.outcomes;
  return (
    <div className="rounded-lg border p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-2">
          <span className="text-sm font-semibold">v{v.version}</span>
          {v.active ? (
            <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
              active
            </span>
          ) : null}
          <span className="text-xs text-muted-foreground">{v.primaryModel}</span>
        </div>
        <div className="text-xs text-muted-foreground">
          {fmtNum(v.runs)} run{v.runs === 1 ? "" : "s"} ·{" "}
          {v.acceptanceRate == null ? "no outcomes" : `${fmtPct(v.acceptanceRate)} accepted`} ·{" "}
          {fmtMicroUsd(v.meanCostMicro)}/call
          {/* Failure rate rides in the header, not buried in the breakdown: a
              version that fails half its calls is the first thing to know about
              it, and it used to be invisible (counted as "unresolved"). */}
          {o.failed > 0 ? (
            <span className="ml-1 font-medium text-destructive">
              · {fmtPct(o.failed / Math.max(1, v.runs))} failed
            </span>
          ) : null}
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <div className="mb-2 text-xs font-medium text-muted-foreground">Outcome distribution</div>
          <Breakdown
            total={o.accepted + o.regenerated + o.edited + o.rejected + o.unresolved + o.failed}
            emptyLabel="No runs in range"
            items={[
              { label: "accepted", value: o.accepted },
              { label: "edited", value: o.edited },
              { label: "regenerated", value: o.regenerated },
              { label: "rejected", value: o.rejected },
              { label: "unresolved", value: o.unresolved },
              { label: "failed", value: o.failed },
            ]}
          />
          {/* WHY they failed — the part an admin can act on (repin the model,
              raise a budget, chase a provider). Without it "failed: 12" is just
              a nicer-looking dead end than "unresolved: 12" was. */}
          {v.failures.length > 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">
              Failures:{" "}
              {v.failures.map((f, i) => (
                <span key={f.code}>
                  {i > 0 ? ", " : ""}
                  <span className="font-medium text-destructive">{f.code}</span> ×{fmtNum(f.runs)}
                </span>
              ))}
            </p>
          ) : null}
        </div>
        <div>
          <div className="mb-2 text-xs font-medium text-muted-foreground">
            Latency by model <span className="font-normal">(successful runs)</span>
          </div>
          {v.latency.length === 0 ? (
            <p className="text-sm text-muted-foreground">No timed runs in range</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="py-1 font-medium">Model</th>
                  <th className="py-1 text-right font-medium">n</th>
                  <th className="py-1 text-right font-medium">mean</th>
                  <th className="py-1 text-right font-medium">p95</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {v.latency.map((l) => (
                  <tr key={l.model}>
                    <td className="py-1.5 pr-2 truncate">{l.model}</td>
                    <td className="py-1.5 text-right tabular-nums text-muted-foreground">{l.runs}</td>
                    <td className="py-1.5 text-right tabular-nums">{fmtDuration(l.meanMs)}</td>
                    <td className="py-1.5 text-right tabular-nums">{fmtDuration(l.p95Ms)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

async function PromptsTab({ range }: { range: Range }) {
  const [versions, funnel] = await Promise.all([promptVersionStats(range), promptFunnel(range)]);
  // Group versions by task (already sorted task ASC, version DESC by the query).
  const byTask = new Map<string, PromptVersionStats[]>();
  for (const v of versions) {
    const list = byTask.get(v.task) ?? [];
    list.push(v);
    byTask.set(v.task, list);
  }
  // Funnel conversion: clicked→accepted (of the users who engaged the wand).
  const conversion = funnel.clicked > 0 ? funnel.accepted / funnel.clicked : null;
  return (
    <div className="space-y-4">
      <Card
        title="Adoption funnel"
        subtitle="Wand shown → clicked → generation shown → accepted / abandoned (R22)"
      >
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <StatCard label="Wand shown" value={fmtNum(funnel.shown)} />
          <StatCard label="Clicked" value={fmtNum(funnel.clicked)} />
          <StatCard label="Generation shown" value={fmtNum(funnel.generationShown)} />
          {/* Adoption "accepted" = kept a generation, INCLUDING edited-then-kept —
              distinct from a version's accepted-OUTCOME rate below (which excludes edited). */}
          <StatCard label="Accepted" value={fmtNum(funnel.accepted)} sub="incl. edited" />
          <StatCard label="Abandoned" value={fmtNum(funnel.abandoned)} />
          <StatCard
            label="Click → accept"
            value={conversion == null ? "—" : fmtPct(conversion)}
            sub="of clicks"
          />
        </div>
      </Card>
      {byTask.size === 0 ? (
        <Card title="Per-version quality" subtitle="Outcome, cost, and latency by prompt version">
          <p className="text-sm text-muted-foreground">No task runs in range</p>
        </Card>
      ) : (
        [...byTask.entries()].map(([task, list]) => (
          <Card
            key={task}
            title={task}
            subtitle="Per prompt version — outcome distribution, mean cost, latency (mean + p95) by model"
          >
            <div className="space-y-3">
              {list.map((v) => (
                <VersionCard key={v.promptId} v={v} />
              ))}
            </div>
          </Card>
        ))
      )}
    </div>
  );
}

async function ImagesTab({ range }: { range: Range }) {
  const [stats, daily, chars, modelCounts, spend, reserves] = await Promise.all([
    imageGenerationStats(range),
    imageDailySeries(range),
    topImageCharacters(range, 8),
    imageModelCounts(range),
    imageSpend(range),
    imageReserveOutcomes(range),
  ]);

  const spendUsd = spend.totalMicro / MICRO_PER_USD;
  // Real money ÷ delivered images — NOT the catalog price. They diverge the
  // moment a price changes mid-range, and this side is the billed one.
  const avgMicro = spend.debits > 0 ? spend.totalMicro / spend.debits : null;
  const refusalRate = stats.total > 0 ? stats.refused / stats.total : null;
  // A released reserve is a refund: a screen refusal OR a generation that died
  // before it could be screened. The refusals are counted exactly (their rows
  // survive), so the remainder is the failure signal. Clamped: the two sources
  // are separate tables and a row can straddle the range boundary.
  const released = reserves.find((x) => x.status === "released")?.count ?? 0;
  const failed = Math.max(0, released - stats.refused);

  const spendByModel = new Map(spend.perModel.map((m) => [m.modelId, m.micro]));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard
          label="Images"
          value={fmtNum(stats.delivered)}
          sub={`${fmtNum(stats.total)} generated · ${fmtNum(stats.users)} users`}
        />
        {/* The ledger debits, not price × count: a refusal or a failure releases
            the reserve and never writes one, so this is money actually taken. */}
        <StatCard label="Spend (billed)" value={fmtUsd(spendUsd)} sub={`${fmtNum(spend.debits)} debits`} />
        <StatCard label="Avg / image" value={fmtMicroUsd(avgMicro)} sub="billed ÷ debits" />
        <StatCard
          label="Refusal rate"
          value={refusalRate == null ? "—" : fmtPct(refusalRate)}
          sub={`${fmtNum(stats.refused)} refused, refunded`}
        />
        <StatCard label="Failed" value={fmtNum(failed)} sub="refunded, never delivered" />
        <StatCard label="Persona images" value={fmtNum(stats.personaImages)} sub="avatars, not ranked below" />
      </div>
      <Grid>
        <Card title="Generations over time" subtitle="Every generation per day, refusals included">
          <LineChart points={fillDailySeries(daily.map((d) => ({ day: d.day, value: d.images })), rangeDays(range))} />
        </Card>
        <Card title="Top characters" subtitle="By image generations in range — persona images excluded">
          <BarList
            emptyLabel="No character images in range"
            items={chars.map((c) => ({
              label: c.character,
              value: c.images,
              note: `${c.users} ${c.users === 1 ? "user" : "users"}`,
            }))}
          />
        </Card>
        <Card title="By model" subtitle="Requests, share of demand, and billed spend">
          {modelCounts.length === 0 ? (
            <p className="text-sm text-muted-foreground">No generations in range</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="py-1 font-medium">Model</th>
                  <th className="py-1 text-right font-medium">Images</th>
                  <th className="py-1 text-right font-medium">Share</th>
                  <th className="py-1 text-right font-medium">Spend</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {modelCounts.map((m) => (
                  <tr key={m.modelId}>
                    <td className="py-1.5 pr-2 truncate">{m.modelId}</td>
                    <td className="py-1.5 text-right tabular-nums">{fmtNum(m.images)}</td>
                    <td className="py-1.5 text-right tabular-nums text-muted-foreground">
                      {stats.total > 0 ? fmtPct(m.images / stats.total) : "—"}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">
                      {fmtUsd((spendByModel.get(m.modelId) ?? 0) / MICRO_PER_USD)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
        <Card title="Screen outcomes" subtitle="Fail-closed screen verdict on every generation (§10.1)">
          <Breakdown
            total={stats.total}
            emptyLabel="No generations in range"
            items={IMAGE_SCREEN_VERDICTS.map((v) => ({
              label: v,
              value: stats.byVerdict.find((b) => b.verdict === v)?.images ?? 0,
            }))}
          />
        </Card>
      </Grid>
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

/** Latency, honest about "not measured". Sub-minute keeps one decimal — a 2.4s
 *  stage must not read "2s", and fmtDuration rounds to whole seconds. */
const fmtLatency = (ms: number | null): string =>
  ms == null ? "—" : ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : fmtDuration(ms);

/**
 * Character builds — how long a cast member takes to build, which stage is
 * slow, and how often a build never lands.
 *
 * Source is the `creator_cast_member` ROW (created_at / started_at / ready_at
 * and the per-section `ms`), not `analytics_event`: durable, no retention
 * prune, one table scan. Rows that finished before the timing columns shipped
 * (2026-09) count in Outcomes but not in the percentiles — hence "measured".
 */
async function BuildsTab({ range }: { range: Range }) {
  const [latency, stages, outcomes, daily] = await Promise.all([
    buildLatencyStats(range),
    buildStageLatency(range),
    buildOutcomes(range),
    buildsDailySeries(range),
  ]);

  // Rates are null, not 0, when there is nothing to divide by — an empty range
  // must not read as a perfect success rate (fragility rule 7).
  const failureRate = outcomes.total > 0 ? outcomes.refunded / outcomes.total : null;
  const abandonRate = outcomes.total > 0 ? outcomes.abandoned / outcomes.total : null;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <StatCard
          label="Builds"
          value={fmtNum(outcomes.total)}
          sub={`${fmtNum(outcomes.ready)} ready`}
        />
        <StatCard
          label="Build time (p50)"
          value={fmtLatency(latency.p50Ms)}
          sub={`${fmtNum(latency.ready)} measured`}
        />
        <StatCard label="Build time (p95)" value={fmtLatency(latency.p95Ms)} sub="enqueue → ready" />
        <StatCard
          label="Queue wait (p50)"
          value={fmtLatency(latency.waitP50Ms)}
          sub={`p95 ${fmtLatency(latency.waitP95Ms)}`}
        />
        <StatCard
          label="Refunded"
          value={failureRate == null ? "—" : fmtPct(failureRate)}
          sub={`${fmtNum(outcomes.refunded)} delivered nothing`}
        />
        <StatCard
          label="Abandoned"
          value={abandonRate == null ? "—" : fmtPct(abandonRate)}
          sub={`${fmtNum(outcomes.abandoned)} drafts, nothing queued`}
        />
      </div>
      <Grid>
        <Card title="Builds over time" subtitle="Cast members enqueued per day">
          <LineChart points={fillDailySeries(daily.map((d) => ({ day: d.day, value: d.builds })), rangeDays(range))} />
        </Card>
        <Card title="How long a build takes" subtitle="Enqueue → ready, measured builds only">
          <Breakdown
            total={latency.ready}
            emptyLabel="No measured builds in range"
            items={latency.buckets.map((b) => ({ label: b.label, value: b.count }))}
          />
        </Card>
        <Card title="By stage" subtitle="Which stage is slow — wall clock per section, not provider time">
          <table className="w-full text-sm">
            <thead className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="py-1 font-medium">Stage</th>
                <th className="py-1 text-right font-medium">Landed</th>
                <th className="py-1 text-right font-medium">Failed</th>
                <th className="py-1 text-right font-medium">p50</th>
                <th className="py-1 text-right font-medium">p95</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {stages.map((s) => (
                <tr key={s.stage}>
                  <td className="py-1.5 pr-2 truncate">{s.label}</td>
                  <td className="py-1.5 text-right tabular-nums">{fmtNum(s.done)}</td>
                  <td className="py-1.5 text-right tabular-nums text-muted-foreground">
                    {s.failed === 0 ? "—" : fmtNum(s.failed)}
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{fmtLatency(s.p50Ms)}</td>
                  <td className="py-1.5 text-right tabular-nums">{fmtLatency(s.p95Ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Why a stage failed" subtitle="Classified error on every failed section">
          <BarList
            emptyLabel="No failed stages in range"
            items={outcomes.byError.map((e) => ({ label: e.code, value: e.count }))}
          />
        </Card>
      </Grid>
    </div>
  );
}

export default async function AdminAnalyticsPage(
  props: {
    searchParams: Promise<{ range?: string | string[]; tab?: string | string[] }>;
  }
) {
  const searchParams = await props.searchParams;
  await requireAdmin();

  const rangeKey = RANGES.some((r) => r.key === firstParam(searchParams.range))
    ? firstParam(searchParams.range)
    : "30d";
  // rangeKey is already constrained to a RANGES key by the `.some(...)` guard
  // above, so this find can't miss today — but drop the non-null assertion (Item
  // 21) so a future edit to that guard degrades to the 30d default instead of a
  // null-deref crash. Mirrors ui.tsx's `?? RANGES[1]`.
  const days = (RANGES.find((r) => r.key === rangeKey) ?? RANGES[1])?.days ?? null;
  const range: Range = { from: days ? new Date(displayNowMs() - days * MS_PER_DAY) : null, to: null };

  const tab = TABS.some((t) => t.key === firstParam(searchParams.tab))
    ? firstParam(searchParams.tab)
    : "overview";

  const href = (t: string, r: string) => `/admin/analytics?tab=${t}&range=${r}`;

  return (
    <main className="container mx-auto max-w-list py-10">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-3xl font-semibold tracking-tight">Analytics</h1>
          <p className="text-sm text-muted-foreground">Usage & behavior across the platform.</p>
        </div>
        <div className="flex items-center gap-1 rounded-lg border p-1">
          {RANGES.map((r) => (
            <Link
              key={r.key}
              href={href(tab, r.key)}
              className={`rounded-md px-3 py-1 text-sm ${
                r.key === rangeKey ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {r.label}
            </Link>
          ))}
        </div>
      </header>

      {/* Sub-navigation — focused views, not one wall of cards. */}
      <nav className="mb-6 flex flex-wrap items-center gap-2" aria-label="Analytics views">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={href(t.key, rangeKey)}
            aria-current={t.key === tab ? "page" : undefined}
            className={`rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors ${
              t.key === tab
                ? "border-primary bg-primary/10 text-primary"
                : "border-transparent text-muted-foreground hover:bg-muted/50 hover:text-foreground"
            }`}
          >
            {t.label}
          </Link>
        ))}
      </nav>

      {tab === "overview" && <OverviewTab range={range} />}
      {tab === "engagement" && <EngagementTab range={range} />}
      {tab === "characters" && <CharactersTab range={range} rangeKey={rangeKey} />}
      {tab === "models" && <ModelsTab range={range} rangeKey={rangeKey} />}
      {tab === "prompts" && <PromptsTab range={range} />}
      {tab === "images" && <ImagesTab range={range} />}
      {tab === "builds" && <BuildsTab range={range} />}
    </main>
  );
}
