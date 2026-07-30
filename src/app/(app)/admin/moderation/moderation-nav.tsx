import Link from "next/link";
import { countOpenItems } from "@/lib/community/moderation-queue";
import { cn } from "@/lib/utils";

/**
 * The moderation surface's own two-entry nav (hi-fi §1a's left rail, laid
 * horizontally under the admin tabs): the queue with its open-count badge, and
 * the audit log. The badge is the GLOBAL open count — it must not move when a
 * filter narrows the list, because it is the size of the backlog, not of the
 * view.
 */
export async function ModerationNav({ current }: { current: "queue" | "audit" }) {
  const open = await countOpenItems();
  return (
    <nav aria-label="Moderation" className="mb-4 flex items-center gap-1.5">
      <Entry href="/admin/moderation" active={current === "queue"}>
        Queue
        {open > 0 ? (
          <span className="ml-1.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-warning px-1.5 text-[10.5px] font-bold text-background tabular-nums">
            {open}
          </span>
        ) : null}
      </Entry>
      <Entry href="/admin/moderation/audit" active={current === "audit"}>
        Audit log
      </Entry>
    </nav>
  );
}

function Entry({
  href,
  active,
  children,
}: {
  href: string;
  active: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "inline-flex items-center rounded-lg px-3 py-2 text-[13px] transition-colors",
        active
          ? "bg-accent font-semibold text-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </Link>
  );
}
