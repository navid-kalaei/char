import { redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession } from "@/lib/auth/current-user";
import { isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { loginPath, onboardingPath } from "@/lib/auth/gate-redirects";
import { AppShell } from "@/components/app-shell";

// The gate layout for the authenticated app, then the standard shell.
//
// The shell (`AppShell`: sidebar + mobile chrome wrapped around the page body)
// is rendered here instead of per-page so it stays mounted across navigations:
// only the body inside swaps, so moving between Characters/Personas/etc. is an
// instant soft transition rather than a full teardown-and-rebuild of the chrome.
//
// Discover (`/`), `/chats/*` and `/images/*` live OUTSIDE this route group and
// mount the same shell themselves — the gates below are therefore repeated in
// their own layouts (auth.md §13). Any gate change has to land in all of them.
export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  if (!session?.user) redirect(await loginPath());

  // 18+ gate FIRST: an account with a stored under-18 birthdate is locked out
  // of the whole platform (Char is adults-only). Checked before onboarding so a
  // minor missing gender hits the exit page, not a form whose API rejects them.
  // /eighteen-plus sits outside this route group, so the redirect can't loop.
  if (isMinor(session.user)) redirect(AGE_RESTRICTED_PATH);

  // Demographics gate: every authenticated user fills age + gender once before
  // reaching the app. This is the only place Discord users can be asked (they
  // never see the signup form), so the gate lives here in the shared shell.
  // /onboarding sits outside this route group, so the redirect can't loop.
  if (needsOnboarding(session.user)) redirect(await onboardingPath());

  return <AppShell>{children}</AppShell>;
}
