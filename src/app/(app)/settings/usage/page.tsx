import { requireUserId } from "@/lib/auth/current-user";
import { listCharacters } from "@/lib/characters/characters";
import { listChats } from "@/lib/chat/chats";
import { PRIVATE_CHAT_TITLE } from "@/lib/chat/chat-list-row";
import { isPrivateChat } from "@/lib/chat/private-chat";
import { usageFacets } from "@/lib/billing/usage-log";
import { UsageTable } from "@/components/usage/usage-table";
import { parseUsageUrlState } from "@/components/usage/usage-filters";
import { USAGE_API } from "@/lib/api-urls";

export const dynamic = "force-dynamic";

// A user's own usage & audit log. The table fetches /api/usage (session-scoped
// server-side); here we supply the chat-title map and the filter facets.
//
// There is deliberately NO character-name map: `usage_event.character_name` is
// denormalized at write time precisely so cross-user analytics can group by a
// stable, readable key (usage-log.ts). A second map keyed by lineage id was
// redundant with that column — and, until migration 0062, silently wrong.
export default async function UsagePage(props: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const userId = await requireUserId();
  // §11.12: the filters live in the URL, so this view is shareable/bookmarkable.
  const initial = parseUsageUrlState(await props.searchParams);
  const [chats, characters, facets] = await Promise.all([
    listChats(userId),
    listCharacters(userId),
    usageFacets(userId),
  ]);

  // A private chat is labelled, never titled: its real title is chat text.
  const labelOf = (c: (typeof chats)[number]) => (isPrivateChat(c) ? PRIVATE_CHAT_TITLE : c.title);
  const chatTitles: Record<string, string> = {};
  for (const c of chats) if (labelOf(c)) chatTitles[c.id] = labelOf(c);

  // The FILTER options are keyed by the humane short ref — the currency the URL
  // and `parseUsageParams` both speak — while `chatTitles` above stays keyed by
  // the internal uuid, which is what `usage_event.chat_id` holds. Built here, at
  // the producer, rather than translated inside the table: both ids are
  // `string`, so keying one with the other would silently render "no options"
  // instead of failing. Offering the whole library (not only what already has
  // usage) keeps this a plain read — picking a quiet character honestly shows
  // an empty log rather than hiding the control.
  const characterOptions = characters
    .filter((c) => !c.archived)
    .map((c) => ({ ref: c.id, name: c.name }));
  const chatOptions = chats
    .filter((c) => labelOf(c))
    .map((c) => ({ ref: c.shortId, title: labelOf(c) }));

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
        chatTitles={chatTitles}
        characterOptions={characterOptions}
        chatOptions={chatOptions}
      />
    </section>
  );
}
