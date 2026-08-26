import { AppShell } from "@/components/app-shell";

/**
 * THE public-page shell — the wrap every logged-out-reachable page gets (set by
 * community slice 1b; Discover, `/u/[handle]`, `/c/`, `/s/`, `/p/`, `/i`,
 * `/t/` mount it).
 *
 * Since the guest-sidebar change (2026-08-26) both states are the ONE
 * `AppShell`: signed in it renders the full sidebar, logged out the GUEST
 * sidebar (public destinations + flagship teasers + Sign in / Create account —
 * see AppNav's `guest` prop). The old logged-out `PublicHeader` bar is retired.
 *
 * Kept as a named door rather than inlining `AppShell` into every public page:
 * it marks "this page is logged-out-reachable" at the mount site, and it is
 * the seam if guest chrome ever needs to diverge again. Pages just wrap their
 * body:
 *
 *   return <PublicShell>{body}</PublicShell>;
 */
export function PublicShell({ children }: { children: React.ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
