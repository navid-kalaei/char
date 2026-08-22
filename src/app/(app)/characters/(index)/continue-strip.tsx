import Link from "next/link";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Card } from "@/components/ui/card";
import { formatRelativeTime } from "@/lib/relative-time";
import { chatUrl } from "@/lib/app-urls";

export interface ContinueRow {
  /** URL refs (humane short ids) — for `chatUrl()`, NOT for API calls. */
  characterRef: string;
  chatRef: string;
  characterName: string;
  avatarPath: string;
  title: string;
  preview: string;
  /** Last activity timestamp — last message's `at`. */
  activityAt: number;
}

/**
 * "Continue your story" — the most recent real conversations, one tap back
 * into the scene. Re-engagement lives here on the library hub, where the user
 * is deciding what to do next, not inside an active chat.
 */
export function ContinueStrip({ rows }: { rows: ContinueRow[] }) {
  if (rows.length === 0) return null;
  return (
    <section className="mb-8">
      <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        Continue your story
      </h2>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {rows.map((r) => (
          <li key={r.chatRef}>
            <Link
              href={chatUrl(r.characterRef, r.chatRef)}
              className="group block h-full focus-visible:outline-hidden"
            >
              <Card className="flex h-full flex-row items-start gap-3 p-3 transition-all group-hover:-translate-y-0.5 group-hover:border-ring group-hover:shadow-lg group-focus-visible:ring-2 group-focus-visible:ring-ring group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background">
                <Avatar className="h-12 w-12 shrink-0">
                  {r.avatarPath ? (
                    <AvatarImage src={r.avatarPath} alt={r.characterName} />
                  ) : null}
                  <AvatarFallback>
                    {r.characterName.slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-sm font-semibold">
                      {r.characterName}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {formatRelativeTime(r.activityAt)}
                    </span>
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {r.title}
                  </div>
                  <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">
                    {r.preview}
                  </p>
                </div>
              </Card>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
