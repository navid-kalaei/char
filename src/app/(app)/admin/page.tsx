import { permanentRedirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth/current-user";
import { ADMIN_USERS_PATH } from "@/lib/app-urls";

export const dynamic = "force-dynamic";

/**
 * `/admin` — 308 to `/admin/users` (UI URL scheme §14).
 *
 * The user table used to render HERE while its members lived at
 * `/admin/users/<id>`, so the collection had no index of its own and `/admin`
 * meant two things at once. The table moved to `/admin/users`; this stub keeps
 * `/admin` resolving (§11.2) as the namespace root.
 *
 * `requireAdmin()` runs BEFORE the redirect deliberately: a non-admin must get
 * the admin gate's answer, not a redirect that leaks the existence of the page
 * behind it. (The `/admin` layout gates too — this is the same defence in depth
 * every admin page carries.)
 */
export default async function AdminRootPage(): Promise<never> {
  await requireAdmin();
  permanentRedirect(ADMIN_USERS_PATH);
}
