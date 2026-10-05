import { requireAdmin } from "@/lib/auth/current-user";
import { AdminTabs } from "./admin-tabs";

// Guards the whole /admin subtree: non-admins are redirected away before any
// admin page renders. (Each admin API route re-checks too — defense in depth.)
// Also the ONE mount of the admin section tabs — pages must not mount their own.
//
// There is deliberately NO `loading.tsx` beside this file. One used to sit here
// and put the entire subtree inside a Suspense boundary, so any `notFound()`
// thrown by an admin page — even from `generateMetadata` — flushed after the
// shell and arrived as an HTTP 200 (auth.md §13; the moderation detail page
// documented the workaround at length). Admin is an internal tool where a
// correct status beats a skeleton, so the boundary is gone and the pages block
// until they can answer honestly. A section that genuinely needs a skeleton can
// add its own `loading.tsx` — but not one that ever 404s.
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireAdmin();
  return (
    <>
      <div className="container mx-auto max-w-list pt-6 sm:pt-10">
        <AdminTabs />
      </div>
      {children}
    </>
  );
}
