import { Page } from "@/components/page";
import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { CHAT_SORT_PARAM, CHAT_VIEW_PARAM, parseChatSort, parseChatView } from "@/lib/chat/chat-list-arrange";
import { loadChatListPage } from "@/lib/chat/chat-list-page";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { displayNowMs, nowMs } from "@/lib/now";
import { TIMEFRAME_PARAM, parseTimeframe } from "@/lib/timeframe";
import { firstValue } from "@/lib/url-params";
import { buttonVariants } from "@/components/ui/button";
import { DiscordNudge } from "@/components/discord-nudge";
import { ListPageHeader } from "@/components/list-page-header";
import { ChatsView } from "./chats-view";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

export default async function ChatsPage(props: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const userId = await requireUserId();
  const searchParams = await props.searchParams;
  // View, sort and window live in the URL (`?view=`/`?sort=`/`?time=`): the
  // server renders the first page of exactly that view, "Show more" and every
  // filter change read `GET /api/chats`. The search text is never in the URL.
  const view = parseChatView(firstValue(searchParams[CHAT_VIEW_PARAM]));
  const sort = parseChatSort(firstValue(searchParams[CHAT_SORT_PARAM]));
  const time = parseTimeframe(firstValue(searchParams[TIMEFRAME_PARAM]));
  const first = await loadChatListPage(userId, {
    view,
    sort,
    time,
    q: "",
    offset: 0,
    limit: LIST_PAGE_SIZE,
    now: displayNowMs(),
  });
  const { counts } = first;

  // With chats, ChatsView owns the header (its summary follows the active tab,
  // search and window); with none there is nothing to be client-side about.
  return (
    <Page>
      {counts.conversations + counts.drafts + counts.archived === 0 ? (
        <>
          <ListPageHeader
            title="Chat history"
            summary="You haven't started a real conversation yet. Pick a character and say hello."
          />
          <EmptyState />
        </>
      ) : (
        <ChatsView first={first} initial={{ view, sort, time }} stamp={nowMs()} />
      )}
    </Page>
  );
}

function EmptyState() {
  return (
    <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center text-muted-foreground">
      <p className="mb-4">No chats yet — pick a character to start one.</p>
      <Link href="/" className={buttonVariants()}>Browse characters</Link>
      <DiscordNudge context="empty_state" className="mx-auto mt-6 max-w-md" />
    </div>
  );
}
