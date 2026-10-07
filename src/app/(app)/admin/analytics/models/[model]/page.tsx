import { Page } from "@/components/page";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth/current-user";
import { modelDetail, rangeDays } from "@/lib/analytics/admin-analytics";
import { buttonVariants } from "@/components/ui/button";
import { Card, StatCard, BarList, LineChart, fillDailySeries, TopUsersTable, fmtNum, fmtUsd } from "../../charts";
import { RANGES, rangeFromKey, firstParam, qs } from "../../ui";

export const dynamic = "force-dynamic";

export default async function ModelDetailPage(
  props: {
    params: Promise<{ model: string }>;
    searchParams: Promise<{ range?: string | string[] }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  await requireAdmin();
  const model = decodeURIComponent(params.model);
  const rangeKey = RANGES.some((r) => r.key === firstParam(searchParams.range)) ? firstParam(searchParams.range) : "30d";
  const { range } = rangeFromKey(rangeKey);

  const d = await modelDetail(range, model);
  if (!d) notFound();

  return (
    <Page>
      <div className="mb-6">
        <Link href={qs("/admin/analytics/models", { range: rangeKey })} className={buttonVariants({ variant: "ghost", size: "sm" })}>← All models</Link>
      </div>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <h1 className="truncate text-2xl font-semibold tracking-tight">{d.model}</h1>
        <div className="flex items-center gap-1 rounded-lg border p-1">
          {RANGES.map((r) => (
            <Link
              key={r.key}
              href={qs(`/admin/analytics/models/${encodeURIComponent(model)}`, { range: r.key })}
              className={`rounded-md px-3 py-1 text-sm ${r.key === rangeKey ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
            >
              {r.label}
            </Link>
          ))}
        </div>
      </header>

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-5">
        <StatCard label="Inferences" value={fmtNum(d.requests)} />
        <StatCard label="Users" value={fmtNum(d.users)} />
        <StatCard label="Characters" value={fmtNum(d.characters)} />
        <StatCard label="Tokens" value={fmtNum(d.tokens)} />
        <StatCard label="Cost" value={fmtUsd(d.costUsd)} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Top users" subtitle="Who uses this model most" className="lg:col-span-2">
          <TopUsersTable users={d.topUsers} totalRequests={d.requests} />
        </Card>

        <Card title="Top characters" subtitle="Characters run on this model">
          <BarList
            items={d.topCharacters.map((c) => ({
              label: c.character,
              value: c.requests,
              note: `${c.users} ${c.users === 1 ? "user" : "users"}`,
              href: qs(`/admin/analytics/characters/${encodeURIComponent(c.character)}`, { range: rangeKey }),
            }))}
          />
        </Card>

        <Card title="Activity over time" subtitle="Inferences per day">
          <LineChart points={fillDailySeries(d.daily.map((x) => ({ day: x.day, value: x.requests })), rangeDays(range))} />
        </Card>
      </div>
    </Page>
  );
}
