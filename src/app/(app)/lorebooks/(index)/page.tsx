import { Page } from "@/components/page";
import { ListPageCreateAction, ListPageHeader } from "@/components/list-page-header";
import { Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import Link from "next/link";
import { requireUserId } from "@/lib/auth/current-user";
import { listLorebookRows } from "@/lib/lorebooks/lorebook-list";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { nowMs } from "@/lib/now";
import { buttonVariants } from "@/components/ui/button";
import { LorebookBindingPaths } from "@/components/lorebook-binding-paths";
import { LorebookList } from "./lorebook-list";

export const dynamic = "force-dynamic";

/**
 * The lorebook MANAGER. Most people attach lore from a character (see the
 * character editor's "Lore" section); this page is the advanced list of every
 * book the user owns. It leads with the RELATIONSHIP — what each book is
 * attached to and when it fires — not the raw entry count (roadmap memory doc
 * §7.0: "show the relationship, not the database").
 *
 * Newest first, paged in SQL: the first page renders here, "Show more" loads
 * the rest (mobile M-24).
 */
export default async function LorebooksPage() {
  const userId = await requireUserId();
  const first = await listLorebookRows(userId, { offset: 0, limit: LIST_PAGE_SIZE });

  return (
    <Page>
      <ListPageHeader
        title="Lore books"
        summary={
          <>
            Every lore book you own. Most people attach lore from a character instead — open a
            character and use its <span className="font-medium">Lore</span> section.
          </>
        }
        action={
          <ListPageCreateAction href="/lorebooks/new" label="New lore book" />
        }
      />

      <LorebookBindingPaths className="mb-6" />

      {first.total === 0 ? (
        <div className="rounded-xl border border-dashed bg-card/40 p-10 text-center">
          <p className="mb-4 text-muted-foreground">
            No lore books yet. The easiest way to start is from a character — open one and attach
            lore there. You can also create a standalone book here.
          </p>
          <Link href="/lorebooks/new" className={cn(buttonVariants(), "gap-2")}>
            <Plus className="size-4" aria-hidden />
            Create a lore book
          </Link>
        </div>
      ) : (
        <LorebookList first={first} stamp={nowMs()} />
      )}
    </Page>
  );
}
