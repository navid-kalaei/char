import { redirect } from "next/navigation";
import { AGE_RESTRICTED_PATH } from "@/lib/auth/auth-paths";
import { getSession } from "@/lib/auth/current-user";
import { isMinor, needsOnboarding } from "@/lib/auth/demographics";
import { onboardingPath } from "@/lib/auth/gate-redirects";

// The (public) group holds Discover (`/`) — reachable logged-out, but ALSO the
// default post-auth landing (auth-form's `next` defaults to "/"). The demographics
// /onboarding gate must therefore run here too, not only in the (app) layout, or
// a freshly signed-up user would land on Discover and skip the age gate.
//
// The gate lives in this LAYOUT (not the page) on purpose: `redirect()` from a
// layout resolves before render and emits a clean HTTP 307, whereas the same call
// in the force-dynamic Discover page degrades to a 1s meta-refresh. Logged-out
// visitors (no session) fall through and see the public Discover page.
//
// `modal` is the parallel slot for the character overlay
// (`@modal/(.)c/[id]/[[...slug]]`): a soft navigation to `/c/…` from any page in
// this group renders the character sheet HERE, over the still-mounted page,
// instead of replacing it. Rendered after `children` so it stacks above.
export default async function PublicLayout({
  children,
  modal,
}: {
  children: React.ReactNode;
  modal: React.ReactNode;
}) {
  const session = await getSession();
  // 18+ lockout first (stored minor account), then the demographics gate.
  // Logged-out visitors (no session) fall through to the public page.
  if (isMinor(session?.user)) redirect(AGE_RESTRICTED_PATH);
  if (needsOnboarding(session?.user)) redirect(await onboardingPath());
  return (
    <>
      {children}
      {modal}
    </>
  );
}
