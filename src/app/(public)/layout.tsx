import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/current-user";
import { needsOnboarding } from "@/lib/auth/demographics";

// The (public) group holds Discover (`/`) — reachable logged-out, but ALSO the
// default post-auth landing (auth-form's `next` defaults to "/"). The demographics
// /onboarding gate must therefore run here too, not only in the (app) layout, or
// a freshly signed-up user would land on Discover and skip the age gate.
//
// The gate lives in this LAYOUT (not the page) on purpose: `redirect()` from a
// layout resolves before render and emits a clean HTTP 307, whereas the same call
// in the force-dynamic Discover page degrades to a 1s meta-refresh. Logged-out
// visitors (no session) fall through and see the public Discover page.
export default async function PublicLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSession();
  if (needsOnboarding(session?.user)) redirect("/onboarding");
  return <>{children}</>;
}
