"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { ScrollRow } from "@/components/ui/scroll-row";
import { ADMIN_USERS_PATH } from "@/lib/app-urls";

// Grouped so the people-management tab reads as distinct from the
// platform/inference config tabs (a divider is drawn where the group changes) —
// otherwise "Char models" looks like it lives under "Users".
const TABS = [
  { href: ADMIN_USERS_PATH, label: "Users", group: "people" },
  { href: "/admin/moderation", label: "Moderation", group: "people" },
  { href: "/admin/analytics", label: "Analytics", group: "platform" },
  // "Models", not "char-models": internal jargon out of the path (§13). The
  // LABEL keeps "Char models" — it is what the managed roster is called.
  { href: "/admin/models", label: "Char models", group: "platform" },
  { href: "/admin/prompts", label: "Prompts", group: "platform" },
  { href: "/admin/billing", label: "Billing", group: "platform" },
  { href: "/admin/promo", label: "Promo", group: "platform" },
  { href: "/admin/usage", label: "Usage", group: "platform" },
];

export function AdminTabs() {
  const pathname = usePathname();
  return (
    <ScrollRow as="nav" aria-label="Admin sections" underline className="items-stretch gap-1">
      {TABS.map((tab, i) => {
        // Prefix match so drill-downs (/admin/analytics/models/…) keep their
        // tab lit. Since the URL redesign the Users tab IS `/admin/users`, so
        // this needs no special case for a bare `/admin` (which 308s there).
        const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
        const prev = i > 0 ? TABS[i - 1] : undefined;
        const newGroup = prev !== undefined && tab.group !== prev.group;
        return (
          <div key={tab.href} className="flex items-stretch">
            {newGroup && <span aria-hidden className="mx-2 h-5 w-px self-center bg-border" />}
            <Link
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                // px-3 below lg: all eight fit a 744 px tablet on one line; phones scroll.
                "-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors lg:px-4",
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
    </ScrollRow>
  );
}
