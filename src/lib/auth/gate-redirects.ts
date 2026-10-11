import { headers } from "next/headers";
import { LOGIN_PATH, ONBOARDING_PATH, PATHNAME_HEADER } from "@/lib/auth/auth-paths";
import { withParam } from "@/lib/url-params";

/**
 * The ONE way a gate builds its redirect, so every door — proxy, layout,
 * `requireUserId`, a self-gating page — returns the user to the page they asked
 * for. A guest who clicked a sidebar feature link, signed up and finished
 * onboarding used to land on Discover: `/onboarding` defaults `next` to `/`,
 * and the layouts redirected bare. Same for an EXPIRED session: the proxy only
 * checks cookie presence, so the server-side `redirect("/login")` fired with no
 * return path.
 *
 * `returnTo` is pure; the async pair read the current path from the header the
 * proxy stamps (a layout has no URL of its own), unless the caller already
 * knows a better one (the start page's `here` carries its own query). Await it
 * only inside the branch that redirects — `async-defer-await`.
 */
export function returnTo(base: string, path: string | null | undefined): string {
  // Discover is every gate's default landing already, so it stays bare.
  return path && path !== "/" ? withParam(base, "next", path) : base;
}

async function requestPath(): Promise<string | null> {
  return (await headers()).get(PATHNAME_HEADER);
}

/** `/login?next=<here>` — for a missing or invalid session. */
export async function loginPath(path?: string): Promise<string> {
  return returnTo(LOGIN_PATH, path ?? (await requestPath()));
}

/** `/onboarding?next=<here>` — for a signed-in user who still owes onboarding. */
export async function onboardingPath(path?: string): Promise<string> {
  return returnTo(ONBOARDING_PATH, path ?? (await requestPath()));
}
