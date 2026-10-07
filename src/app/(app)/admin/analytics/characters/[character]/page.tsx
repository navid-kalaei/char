import { Page } from "@/components/page";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth/current-user";
import { characterDetail, rangeDays } from "@/lib/analytics/admin-analytics";
import { buttonVariants } from "@/components/ui/button";
import { Card, StatCard, BarList, LineChart, fillDailySeries, Breakdown, TopUsersTable, fmtNum, fmtUsd } from "../../charts";
import { RANGES, rangeFromKey, firstParam, qs } from "../../ui";

export const dynamic = "force-dynamic";

const AGE_ORDER = ["<18", "18-24", "25-34", "35-44", "45+", "unknown"];

export default async function CharacterDetailPage(
  props: {
    params: Promise<{ character: string }>;
    searchParams: Promise<{ range?: string | string[] }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  await requireAdmin();
  const key = decodeURIComponent(params.character);
  const rangeKey = RANGES.some((r) => r.key === firstParam(searchParams.range)) ? firstParam(searchParams.range) : "30d";
  const { range } = rangeFromKey(rangeKey);

  const d = await characterDetail(range, key);
  if (!d) notFound();

  const gender = new Map<string, number>();
  const age = new Map<string, number>();
  for (const c of d.audience) {
    gender.set(c.gender, (gender.get(c.gender) ?? 0) + c.users);
    age.set(c.ageBucket, (age.get(c.ageBucket) ?? 0) + c.users);
  }
  const genderItems = [...gender.entries()].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }));
  const ageItems = AGE_ORDER.filter((a) => age.has(a)).map((label) => ({ label, value: age.get(label) ?? 0 }));
  const knownGender = [...gender.entries()].filter(([k]) => k !== "unknown").reduce((s, [, v]) => s + v, 0);

  return (
    <Page>
      <div className="mb-6">
        <Link href={qs("/admin/analytics/characters", { range: rangeKey })} className={buttonVariants({ variant: "ghost", size: "sm" })}>← All characters</Link>
      </div>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <h1 className="truncate text-2xl font-semibold tracking-tight">{d.character}</h1>
        <div className="flex items-center gap-1 rounded-lg border p-1">
          {RANGES.map((r) => (
            <Link
              key={r.key}
              href={qs(`/admin/analytics/characters/${encodeURIComponent(key)}`, { range: r.key })}
              className={`rounded-md px-3 py-1 text-sm ${r.key === rangeKey ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
            >
              {r.label}
            </Link>
          ))}
        </div>
      </header>

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-5">
        <StatCard label="Sessions" value={fmtNum(d.sessions)} sub="chats" />
        <StatCard label="Inferences" value={fmtNum(d.requests)} />
        <StatCard label="Users" value={fmtNum(d.users)} />
        <StatCard label="Tokens" value={fmtNum(d.tokens)} />
        <StatCard label="Cost" value={fmtUsd(d.costUsd)} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Models used" subtitle="Which models this character runs on">
          <BarList
            items={d.models.map((m) => ({
              label: m.model,
              value: m.requests,
              display: fmtNum(m.requests),
              note: `${fmtNum(m.tokens)} tok`,
              href: qs(`/admin/analytics/models/${encodeURIComponent(m.model)}`, { range: rangeKey }),
            }))}
          />
        </Card>

        <Card
          title="Audience"
          subtitle={
            knownGender > 0
              ? `${d.users} users · ${knownGender} with known gender`
              : `${d.users} users · demographics not provided`
          }
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Gender</div>
              <Breakdown items={genderItems} total={d.users} />
            </div>
            <div>
              <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Age</div>
              <Breakdown items={ageItems} total={d.users} />
            </div>
          </div>
        </Card>

        <Card
          title="Top users"
          subtitle="Who interacts with this character most"
          className="lg:col-span-2"
        >
          <TopUsersTable users={d.topUsers} totalRequests={d.requests} />
        </Card>

        <Card title="Activity over time" subtitle="Inferences per day" className="lg:col-span-2">
          <LineChart points={fillDailySeries(d.daily.map((x) => ({ day: x.day, value: x.requests })), rangeDays(range))} />
        </Card>
      </div>
    </Page>
  );
}
