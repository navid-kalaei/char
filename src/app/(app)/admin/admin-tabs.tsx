"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

// Grouped so the people-management tab reads as distinct from the
// platform/inference config tabs (a divider is drawn where the group changes) —
// otherwise "Char models" looks like it lives under "Users".
const TABS = [
  { href: "/admin", label: "Users", group: "people" },
  { href: "/admin/moderation", label: "Moderation", group: "people" },
  { href: "/admin/analytics", label: "Analytics", group: "platform" },
  { href: "/admin/char-models", label: "Char models", group: "platform" },
  { href: "/admin/prompts", label: "Prompts", group: "platform" },
  { href: "/admin/billing", label: "Billing", group: "platform" },
  { href: "/admin/promo", label: "Promo", group: "platform" },
  { href: "/admin/usage", label: "Usage", group: "platform" },
];

export function AdminTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Admin sections" className="flex items-stretch gap-1 border-b">
      {TABS.map((tab, i) => {
        // Prefix match so drill-downs (/admin/analytics/models/…) keep their tab
        // lit; "/admin" itself is the Users tab, whose subtree is /admin/users.
        const active =
          pathname === tab.href ||
          (tab.href === "/admin"
            ? pathname.startsWith("/admin/users")
            : pathname.startsWith(`${tab.href}/`));
        const prev = i > 0 ? TABS[i - 1] : undefined;
        const newGroup = prev !== undefined && tab.group !== prev.group;
        return (
          <div key={tab.href} className="flex items-stretch">
            {newGroup && <span aria-hidden className="mx-2 h-5 w-px self-center bg-border" />}
            <Link
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "-mb-px border-b-2 px-4 py-2 text-sm font-medium transition-colors",
                active
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              {tab.label}
            </Link>
          </div>
        );
      })}
    </nav>
  );
}
