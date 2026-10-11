import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth/current-user";
import { loginPath } from "@/lib/auth/gate-redirects";
import { resolveIdeaRef } from "@/lib/characters/creator-store";

// The cast page's 404 lives HERE, not in page.tsx: a layout renders outside its
// own segment's loading.tsx, so an unknown idea is a real 404 status — thrown
// under the skeleton's Suspense it would stream as a 200 (route-guard check).
// `(index)` keeps the skeleton off the sibling [memberRef] sheet, which 404s
// on its own. Auth/18+/onboarding are inherited from the (app) layout.
export default async function CastIndexLayout(props: {
  params: Promise<{ ideaRef: string }>;
  children: React.ReactNode;
}) {
  const ideaRef = decodeURIComponent((await props.params).ideaRef);
  const session = await getSession();
  if (!session?.user) redirect(await loginPath());
  if (!(await resolveIdeaRef(session.user.id, ideaRef))) notFound();
  return props.children;
}
