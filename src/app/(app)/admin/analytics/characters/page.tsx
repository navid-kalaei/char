import { Page } from "@/components/page";
import Link from "next/link";
import { requireAdmin } from "@/lib/auth/current-user";
import { characterList, type CharacterRow } from "@/lib/analytics/admin-analytics";
import { buttonVariants } from "@/components/ui/button";
import { fmtNum } from "../charts";
import { RANGES, rangeFromKey, firstParam, qs, RangeSelector, AnalyticsTable, type Column } from "../ui";

export const dynamic = "force-dynamic";
const PAGE_SIZE = 30;
const SORTS = new Set(["requests", "sessions", "users", "tokens", "name"]);

export default async function CharactersListPage(
  props: {
    searchParams: Promise<{ range?: string | string[]; q?: string | string[]; sort?: string | string[]; dir?: string | string[]; page?: string | string[] }>;
  }
) {
  const searchParams = await props.searchParams;
  await requireAdmin();
  const rangeKey = RANGES.some((r) => r.key === firstParam(searchParams.range)) ? firstParam(searchParams.range) : "30d";
  const { range } = rangeFromKey(rangeKey);
  const q = firstParam(searchParams.q).trim();
  const sort = SORTS.has(firstParam(searchParams.sort)) ? firstParam(searchParams.sort) : "requests";
  const dir: "asc" | "desc" = firstParam(searchParams.dir) === "asc" ? "asc" : "desc";
  const page = Math.max(1, parseInt(firstParam(searchParams.page), 10) || 1);

  const { rows, total } = await characterList(range, { q, sort, dir, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });

  const base = "/admin/analytics/characters";
  const makeHref = (o: Partial<{ q: string; sort: string; dir: string; page: number }>) =>
    qs(base, { range: rangeKey, q, sort, dir, page, ...o });

  const columns: Column<CharacterRow>[] = [
    { key: "name", label: "Character", sortable: true, render: (r) => r.character },
    { key: "sessions", label: "Sessions", align: "right", sortable: true, render: (r) => fmtNum(r.sessions ?? 0) },
    { key: "requests", label: "Inferences", align: "right", sortable: true, render: (r) => fmtNum(r.requests) },
    { key: "users", label: "Users", align: "right", sortable: true, render: (r) => fmtNum(r.users) },
    { key: "tokens", label: "Tokens", align: "right", sortable: true, render: (r) => fmtNum(r.tokens) },
  ];

  return (
    <Page>
      <div className="mb-6">
        <Link href={qs("/admin/analytics", { tab: "characters", range: rangeKey })} className={buttonVariants({ variant: "ghost", size: "sm" })}>← Analytics</Link>
      </div>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">All characters</h1>
          <p className="text-sm text-muted-foreground">By interactions in range. Click a character for its breakdown.</p>
        </div>
        <RangeSelector current={rangeKey} makeHref={(rk) => qs(base, { range: rk, q, sort, dir })} />
      </header>
      <AnalyticsTable
        columns={columns}
        rows={rows}
        sort={sort}
        dir={dir}
        page={page}
        pageSize={PAGE_SIZE}
        total={total}
        q={q}
        hidden={{ range: rangeKey, sort, dir }}
        makeHref={makeHref}
        rowHref={(r) => qs(`${base}/${encodeURIComponent(r.character)}`, { range: rangeKey })}
        searchPlaceholder="Search characters…"
      />
    </Page>
  );
}
