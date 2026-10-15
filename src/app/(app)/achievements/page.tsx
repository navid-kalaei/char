import type { Metadata } from "next";
import { Page, PageTitle } from "@/components/page";
import { requireUserId } from "@/lib/auth/current-user";
import { ACHIEVEMENT_KEYS, ACHIEVEMENTS } from "@/lib/achievements/keys";
import { listAchievements } from "@/lib/achievements/unlock";
import { cn } from "@/lib/utils";

/**
 * `/achievements` — every achievement in the closed union, locked or unlocked
 * with its date (docs/features/celebrations.md §Achievements).
 *
 * It sits in the `(app)` route group, which is the whole access story: that
 * layout already redirects a logged-out visitor to /login and enforces the 18+
 * and onboarding gates, so this page inherits all of them and adds no fifth
 * gate mount (auth.md §13 — the route-group trap). `requireUserId()` on top is
 * the page's own belt-and-braces, and what scopes the read. No user text is
 * rendered, so no ph-no-capture.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Achievements · Char",
  robots: { index: false },
};

const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

export default async function AchievementsPage() {
  const userId = await requireUserId();
  const unlocked = new Map((await listAchievements(userId)).map((row) => [row.key, row.unlockedAt]));
  const count = unlocked.size;

  return (
    <Page width="form">
      <PageTitle>Achievements</PageTitle>
      <p className="mt-1 text-sm text-muted-foreground">
        {count} of {ACHIEVEMENT_KEYS.length} unlocked
      </p>
      <ul className="mt-6 space-y-3">
        {ACHIEVEMENT_KEYS.map((key) => {
          const { title, body, icon } = ACHIEVEMENTS[key];
          const unlockedAt = unlocked.get(key);
          const done = unlockedAt !== undefined;
          return (
            <li
              key={key}
              data-achievement={key}
              data-unlocked={done ? "true" : "false"}
              className={cn(
                "flex items-center gap-4 rounded-2xl border bg-card px-4 py-3 text-card-foreground",
                !done && "opacity-60",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "grid size-11 shrink-0 place-items-center rounded-xl text-2xl",
                  done ? "bg-primary/15" : "bg-muted grayscale",
                )}
              >
                {icon}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{title}</p>
                <p className="text-sm text-muted-foreground">{body}</p>
              </div>
              <p className="shrink-0 text-xs text-muted-foreground">
                {done ? (
                  <>
                    Unlocked <time dateTime={new Date(unlockedAt).toISOString()}>{dateFormat.format(unlockedAt)}</time>
                  </>
                ) : (
                  "Locked"
                )}
              </p>
            </li>
          );
        })}
      </ul>
    </Page>
  );
}
