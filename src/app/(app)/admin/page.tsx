import Link from "next/link";
import { headers } from "next/headers";
import { auth } from "@/lib/auth/auth";
import { requireAdmin } from "@/lib/auth/current-user";
import { Button } from "@/components/ui/button";
import { AdminUsersTable, type AdminUser } from "./admin-users-table";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const adminId = await requireAdmin();
  const result = await auth.api.listUsers({
    query: { limit: 500, sortBy: "createdAt", sortDirection: "desc" },
    headers: headers(),
  });
  const users: AdminUser[] = result.users.map((u) => ({
    id: u.id,
    name: u.name ?? null,
    email: u.email,
    role: (u as { role?: string }).role ?? null,
    banned: (u as { banned?: boolean | null }).banned ?? null,
    createdAt: u.createdAt,
  }));

  return (
    <main className="container mx-auto max-w-4xl py-10">
      <div className="mb-6">
        <Link href="/">
          <Button variant="ghost" size="sm">← All characters</Button>
        </Link>
      </div>
      <header className="mb-8 space-y-1 border-b pb-6">
        <h1 className="text-3xl font-semibold tracking-tight">Users</h1>
        <p className="text-sm text-muted-foreground">
          {users.length} account{users.length === 1 ? "" : "s"}. Disabling a user blocks
          their login and disables their SillyTavern account; their data is retained.
        </p>
      </header>
      <AdminUsersTable users={users} currentAdminId={adminId} />
    </main>
  );
}
