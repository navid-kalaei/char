import { requireAdmin } from "@/lib/auth/current-user";

// Guards the whole /admin subtree: non-admins are redirected away before any
// admin page renders. (Each admin API route re-checks too — defense in depth.)
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireAdmin();
  return <>{children}</>;
}
