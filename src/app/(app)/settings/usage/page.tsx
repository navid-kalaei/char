import { requireUserId } from "@/lib/auth/current-user";
import { listCharacters } from "@/lib/characters/characters";
import { listChats } from "@/lib/chat/chats";
import { usageFacets } from "@/lib/billing/usage-log";
import { UsageTable } from "@/components/usage/usage-table";
import { parseUsageUrlState } from "@/components/usage/usage-filters";
import { USAGE_API } from "@/lib/api-urls";

export const dynamic = "force-dynamic";

// A user's own usage & audit log. The table fetches /api/usage (session-scoped
// server-side); here we just supply the label maps and filter facets so stored
// ids render as character names / chat titles.
export default async function UsagePage(props: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const userId = await requireUserId();
  // §11.12: the filters live in the URL, so this view is shareable/bookmarkable.
  const initial = parseUsageUrlState(await props.searchParams);
  const [characters, chats, facets] = await Promise.all([
    listCharacters(userId),
    listChats(userId),
    usageFacets(userId),
  ]);

  const characterNames: Record<string, string> = {};
  for (const c of characters) characterNames[c.id] = c.name;
  const chatTitles: Record<string, string> = {};
  for (const c of chats) if (c.title) chatTitles[c.id] = c.title;

  return (
    <section className="space-y-4">
      <header className="space-y-1">
        <h2 className="text-lg font-semibold">Usage</h2>
        <p className="text-sm text-muted-foreground">
          Every chat reply and summary your account generates is logged here.
          Token counts and costs are estimates for your own reference.
        </p>
      </header>
      <UsageTable
        mode="user"
        endpoint={USAGE_API}
        basePath="/settings/usage"
        initial={initial}
        providers={facets.providers}
        models={facets.models}
        characterNames={characterNames}
        chatTitles={chatTitles}
      />
    </section>
  );
}
