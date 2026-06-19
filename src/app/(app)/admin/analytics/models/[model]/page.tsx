import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth/current-user";
import { modelDetail } from "@/lib/admin-analytics";
import { Button } from "@/components/ui/button";
import { Card, StatCard, BarList, LineChart, fmtNum, fmtUsd } from "../../charts";
import { RANGES, rangeFromKey, firstParam, qs } from "../../ui";

export const dynamic = "force-dynamic";

export default async function ModelDetailPage({
  params,
  searchParams,
}: {
  params: { model: string };
  searchParams: { range?: string | string[] };
}) {
  await requireAdmin();
  const model = decodeURIComponent(params.model);
  const rangeKey = RANGES.some((r) => r.key === firstParam(searchParams.range)) ? firstParam(searchParams.range) : "30d";
  const { range } = rangeFromKey(rangeKey);

  const d = await modelDetail(range, model);
  if (!d) notFound();

  return (
    <main className="container mx-auto max-w-4xl py-10">
      <div className="mb-6">
        <Link href={qs("/admin/analytics/models", { range: rangeKey })}>
          <Button variant="ghost" size="sm">← All models</Button>
        </Link>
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

        <Card title="Top users" subtitle="Who uses this model most">
          {d.topUsers.length === 0 ? (
            <p className="text-sm text-muted-foreground">No users in range</p>
          ) : (
            <ul className="space-y-1.5 text-sm">
              {d.topUsers.map((u) => (
                <li key={u.userId} className="flex items-center justify-between gap-2">
                  <Link href={`/admin/users/${encodeURIComponent(u.userId)}`} className="truncate text-primary hover:underline">
                    {u.email ?? u.userId}
                  </Link>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {fmtNum(u.requests)}
                    <span className="ml-1 text-xs text-muted-foreground/70">{fmtNum(u.tokens)} tok</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Activity over time" subtitle="Inferences per day" className="lg:col-span-2">
          <LineChart points={d.daily.map((x) => ({ label: x.day.slice(5), value: x.requests }))} />
        </Card>
      </div>
    </main>
  );
}
