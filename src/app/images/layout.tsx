import { redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession } from "@/lib/auth/current-user";
import { isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { loginPath, onboardingPath } from "@/lib/auth/gate-redirects";

/**
 * The gate layout for the WHOLE `/images` tree — the My images index and every
 * private image page `/images/<ref>` (UI URL scheme §14; the `/chats` shape).
 *
 * The tree lives outside the `(app)` route group because the viewer needs a
 * different shell (the 64px rail, full-bleed on phones — the same one the chat
 * room and the signed-in `/i/<id>` lightbox use), and a route group binds one
 * shell to one gate. So the split is by RESPONSIBILITY: gates here, once, for
 * everything under `/images`; shells in the two child layouts
 * (`(index)/layout.tsx` = the standard `AppShell`, `[ref]/layout.tsx` = the
 * forced `RailShell`).
 *
 * All three gates are load-bearing HERE: the page's own `requireUserId()` never
 * checks onboarding, and a `redirect()` from a force-dynamic page degrades to a
 * meta-refresh instead of a clean 307 (auth.md §13). A logged-out visitor is
 * bounced by `proxy.ts` first; the `loginPath()` redirect stays as defence in depth
 * because the proxy checks cookie PRESENCE, not validity. Both targets sit
 * outside this tree, so no redirect can loop.
 */
export default async function ImagesLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session?.user) redirect(await loginPath());
  // 18+ lockout FIRST (a stored under-18 birthdate locks the whole platform),
  // then the demographics gate — same order as every other gate mount.
  if (isMinor(session.user)) redirect(AGE_RESTRICTED_PATH);
  if (needsOnboarding(session.user)) redirect(await onboardingPath());
  return children;
}
