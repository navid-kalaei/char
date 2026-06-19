"use client";

import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface DetailTab {
  key: string;
  label: string;
  content: ReactNode;
}

/**
 * Section switcher for the user detail page. Content for every tab is rendered
 * server-side and passed in as nodes; this only toggles visibility, so the
 * detail page fetches its data once. Adding a future section (e.g. Billing) is
 * just another entry in the tabs array on the server.
 */
export function AdminUserDetail({ tabs }: { tabs: DetailTab[] }) {
  const [active, setActive] = useState(tabs[0]?.key ?? "");
  const current = tabs.find((t) => t.key === active) ?? tabs[0];

  return (
    <div className="space-y-4">
      <nav className="flex items-stretch gap-1 border-b" aria-label="User sections">
        {tabs.map((t) => {
          const isActive = t.key === current?.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setActive(t.key)}
              aria-current={isActive ? "page" : undefined}
              className={cn(
                "-mb-px border-b-2 px-4 py-2 text-sm font-medium transition-colors",
                isActive
                  ? "border-primary text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              {t.label}
            </button>
          );
        })}
      </nav>
      <div>{current?.content}</div>
    </div>
  );
}
