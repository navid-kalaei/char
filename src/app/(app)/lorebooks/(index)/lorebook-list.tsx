"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ShowMore } from "@/components/show-more";
import { LOREBOOKS_API } from "@/lib/api-urls";
import { LIST_PAGE_SIZE } from "@/lib/list-page";
import { type LorebookListRow, LorebookListRowSchema } from "@/lib/lorebooks/lorebook-types";
import { usePagedQuery, type Page } from "@/lib/hooks/use-paged-query";
import { withParam } from "@/lib/url-params";
import { pagedSchema } from "@/lib/validators";
import { LorebookListActions } from "./list-actions";

const PageSchema = pagedSchema(LorebookListRowSchema);

/**
 * The manager's rows: the server renders the first page (`first`), "Show more"
 * appends the next from `GET /api/lorebooks`. `stamp` changes on every server
 * render, so a delete's `router.refresh()` starts the list clean.
 */
export function LorebookList({ first, stamp }: { first: Page<LorebookListRow>; stamp: number }) {
  const list = usePagedQuery(withParam(LOREBOOKS_API, "v", String(stamp)), PageSchema, {
    pageSize: LIST_PAGE_SIZE,
    keyOf: (book) => book.ref,
    first,
  });
  return (
    <>
      <ul className="space-y-4">
        {list.rows.map((book) => (
          <li key={book.ref}>
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1.5">
                    <CardTitle className="truncate">{book.name}</CardTitle>
                    {/* Relationship first — chips for each way this book fires. */}
                    <div className="flex flex-wrap gap-1.5 text-xs">
                      {book.globallyEnabled ? (
                        <Chip tone="emerald">🌐 Global · every chat</Chip>
                      ) : null}
                      {book.characterNames.length ? (
                        <Chip tone="sky">👤 {book.characterNames.join(", ")}</Chip>
                      ) : null}
                      {book.personaNames.length ? (
                        <Chip tone="neutral">🎭 Persona: {book.personaNames.join(", ")}</Chip>
                      ) : null}
                      {!book.globallyEnabled && !book.characterNames.length && !book.personaNames.length ? (
                        <Chip tone="muted">Unlinked · won’t inject until attached</Chip>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {book.entryCount} {book.entryCount === 1 ? "entry" : "entries"}
                    </p>
                  </div>
                  <LorebookListActions lorebookRef={book.ref} />
                </div>
              </CardHeader>
              {book.description ? (
                <CardContent>
                  <p className="text-sm text-muted-foreground">{book.description}</p>
                </CardContent>
              ) : null}
            </Card>
          </li>
        ))}
      </ul>
      <ShowMore
        shown={list.rows.length}
        total={list.total}
        onMore={list.more}
        loading={list.loadingMore}
        failed={!!list.error}
      />
    </>
  );
}

// ponytail: a hue-keyed DECORATIVE palette, deliberately left on Tailwind colours
// by the token sweep — `tone="emerald"` names a colour, not a meaning, so wiring
// one entry to --success would make the map lie (same call as the /admin/analytics
// chart series). Becomes tokens the day these chips get semantic names.
// No `violet` entry on purpose: the design pack reserves violet for remix + the
// AI wand, so the persona chip that used it is neutral now (owner's call, step 2).
const TONES: Record<string, string> = {
  emerald: "bg-emerald-500/15 text-emerald-300",
  sky: "bg-sky-500/15 text-sky-300",
  neutral: "bg-secondary text-foreground",
  muted: "bg-muted text-muted-foreground",
};

function Chip({ tone, children }: { tone: keyof typeof TONES | string; children: React.ReactNode }) {
  return (
    <span className={`rounded-full px-2 py-0.5 ${TONES[tone] ?? TONES.muted}`}>{children}</span>
  );
}
