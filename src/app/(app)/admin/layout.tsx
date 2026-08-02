import { requireAdmin } from "@/lib/auth/current-user";
import { AdminTabs } from "./admin-tabs";

// Guards the whole /admin subtree: non-admins are redirected away before any
// admin page renders. (Each admin API route re-checks too — defense in depth.)
// Also the ONE mount of the admin section tabs — pages must not mount their own.
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireAdmin();
  return (
    <>
      <div className="container mx-auto max-w-list pt-10">
        <AdminTabs />
      </div>
      {children}
    </>
  );
}
