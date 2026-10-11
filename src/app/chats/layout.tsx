import { redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession } from "@/lib/auth/current-user";
import { isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { loginPath, onboardingPath } from "@/lib/auth/gate-redirects";

/**
 * The gate layout for the WHOLE `/chats` tree — the index, `/chats/import`, and
 * every chat room (UI URL scheme §14).
 *
 * The tree lives outside the `(app)` route group because the rooms need a
 * different shell (the 64px rail; chat's art header owns the mobile viewport),
 * and a route group binds one shell to one gate. So the split is by
 * RESPONSIBILITY instead: gates here, once, for everything under `/chats`;
 * shells in the two child layouts (`(index)/layout.tsx` = the standard `AppNav`,
 * `[id]/layout.tsx` = the forced rail).
 *
 * That is the route-group trap (auth.md §13) answered head-on: before the URL
 * redesign `/chat/*` carried its own copy of these gates while `/chats` and
 * `/import` inherited `(app)`'s, so the same three rules lived in two places and
 * a new sibling route could silently inherit neither.
 *
 * A logged-out visitor never reaches this layout — `proxy.ts` bounces them to
 * `/login` first — but the `loginPath()` redirect stays as defence in depth, because
 * the proxy checks cookie PRESENCE, not validity. Both targets sit outside this
 * tree, so no redirect can loop.
 */
export default async function ChatsLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session?.user) redirect(await loginPath());
  // 18+ lockout FIRST (a stored under-18 birthdate locks the whole platform),
  // then the demographics gate — same order as every other gate mount.
  if (isMinor(session.user)) redirect(AGE_RESTRICTED_PATH);
  if (needsOnboarding(session.user)) redirect(await onboardingPath());
  return children;
}
