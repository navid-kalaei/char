"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { ScrollRow } from "@/components/ui/scroll-row";
import { BILLING_PATH, CONNECTION_PATH, PRIVACY_SETTINGS_PATH, USAGE_PATH } from "@/lib/app-urls";

const TABS = [
  { href: "/settings", label: "Prompt" },
  // Connection & model — provider/BYOK settings, moved under /settings by the
  // URL redesign (§13). It used to be a bare `/connection` root reached from a
  // floating button above the tab bar; now that it is a settings page it takes
  // a settings tab like every sibling.
  { href: CONNECTION_PATH, label: "Connection" },
  { href: "/settings/account", label: "Account" },
  { href: BILLING_PATH, label: "Billing" },
  { href: PRIVACY_SETTINGS_PATH, label: "Privacy" },
  { href: USAGE_PATH, label: "Usage" },
];

export function SettingsTabs() {
  const pathname = usePathname();
  return (
    <ScrollRow as="nav" aria-label="Settings sections" underline className="mb-8 gap-1">
      {TABS.map((tab) => {
        // Prefix match so nested pages (/settings/billing/payments) light
        // their parent tab; "/settings" itself stays exact or it matches all.
        const active =
          pathname === tab.href ||
          (tab.href !== "/settings" && pathname.startsWith(`${tab.href}/`));
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "-mb-px whitespace-nowrap border-b-2 px-4 py-2 text-sm font-medium transition-colors",
              active
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </ScrollRow>
  );
}
