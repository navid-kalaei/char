import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth/current-user";
import { characterDetail } from "@/lib/admin-analytics";
import { Button } from "@/components/ui/button";
import { Card, StatCard, BarList, LineChart, StackedBar, fmtNum, fmtUsd } from "../../charts";
import { RANGES, rangeFromKey, firstParam, qs } from "../../ui";

export const dynamic = "force-dynamic";

const PALETTE = ["bg-primary/70", "bg-blue-500", "bg-pink-500", "bg-amber-500", "bg-emerald-500", "bg-violet-500", "bg-rose-500", "bg-muted-foreground/40"];
const AGE_ORDER = ["<18", "18-24", "25-34", "35-44", "45+", "unknown"];

export default async function CharacterDetailPage({
  params,
  searchParams,
}: {
  params: { character: string };
  searchParams: { range?: string | string[] };
}) {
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
  const genderKeys = [...gender.keys()];
  const genderSegs = [...gender.entries()].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({
    label,
    value,
    className: PALETTE[genderKeys.indexOf(label) % PALETTE.length],
  }));
  const ageSegs = AGE_ORDER.filter((a) => age.has(a)).map((label, i) => ({ label, value: age.get(label) ?? 0, className: PALETTE[i % PALETTE.length] }));

  return (
    <main className="container mx-auto max-w-4xl py-10">
      <div className="mb-6">
        <Link href={qs("/admin/analytics/characters", { range: rangeKey })}>
          <Button variant="ghost" size="sm">← All characters</Button>
        </Link>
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

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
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

        <Card title="Top users" subtitle="Who interacts with this character most">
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

        <Card title="Audience" subtitle="Gender & age of interacting users">
          {d.users === 0 ? (
            <p className="text-sm text-muted-foreground">No demographic data</p>
          ) : (
            <div className="space-y-3">
              <div>
                <div className="mb-1 text-xs text-muted-foreground">Gender</div>
                <StackedBar segments={genderSegs} />
              </div>
              <div>
                <div className="mb-1 text-xs text-muted-foreground">Age</div>
                <StackedBar segments={ageSegs} />
              </div>
            </div>
          )}
        </Card>

        <Card title="Activity over time" subtitle="Inferences per day">
          <LineChart points={d.daily.map((x) => ({ label: x.day.slice(5), value: x.requests }))} />
        </Card>
      </div>
    </main>
  );
}
