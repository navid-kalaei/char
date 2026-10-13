import AdminUserChatsPage from "../page";

export const dynamic = "force-dynamic";

/**
 * `/admin/users/<userId>/chats/<chatId>` — the chat viewer with ONE
 * conversation open (UI URL scheme §14). It was `?chat=<id>`: a query param
 * that selected a RESOURCE, which §11.1 makes a path segment.
 *
 * It renders the parent page, which preloads THIS chat's transcript (instead
 * of the most recent) beside the first page of the list. The parent reads
 * `chatId` from its own `params`, which Next supplies for the matched route
 * either way.
 */
export default AdminUserChatsPage;
