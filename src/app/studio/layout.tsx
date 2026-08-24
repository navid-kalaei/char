import { redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession } from "@/lib/auth/current-user";
import { isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { RailShell } from "@/components/app-shell";

// The studio lives OUTSIDE the (app) route group (like the chat room), so this
// layout re-applies the shell itself — the ONE RailShell definition, never a
// hand-copy (docs/architecture/app-shell-and-navigation.md): the canvas wants
// the viewport, and the nav stays one click away.
//
// Gate order matches every other layout (auth.md §13): the 18+ lockout first,
// then onboarding — a clean 307 from the layout, never a page meta-refresh.
// proxy.ts already bounces cookie-less visitors to /login before this runs;
// pages additionally call requireUserId().
export default async function StudioLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  if (isMinor(session?.user)) redirect(AGE_RESTRICTED_PATH);
  if (needsOnboarding(session?.user)) redirect("/onboarding");

  return <RailShell>{children}</RailShell>;
}
