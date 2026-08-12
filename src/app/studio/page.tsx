// /studio — the entry point. A returning user lands straight on their last
// character + session (never a home screen as a blocker); only a first-time
// visitor sees the studio home: "Who are we creating today?" + their
// characters + the generable community shelf (slice 4; hides when empty).

import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUserId } from "@/lib/auth/current-user";
import { studioUrl } from "@/lib/app-urls";
import { getLastStudioPointer } from "@/lib/studio/sessions";
import {
  loadCommunityCharacters,
  loadPickerCharacters,
} from "@/app/studio/[characterRef]/load-studio";
import { StudioCommunityShelf } from "@/components/studio/studio-community-browse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function StudioHomePage() {
  const userId = await requireUserId();
  const last = await getLastStudioPointer(userId);
  if (last) redirect(studioUrl(last.characterShortId, last.sessionShortId));

  const [characters, community] = await Promise.all([
    loadPickerCharacters(userId),
    loadCommunityCharacters(userId),
  ]);

  return (
    <main className="mx-auto w-full max-w-3xl px-5 py-10">
      <h1 className="text-2xl font-bold">Who are we creating today?</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Pick a character and describe the image — the studio writes the prompts for you.
      </p>
      {characters.length > 0 ? (
        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {characters.map((c) => (
            <Link
              key={c.ref}
              href={studioUrl(c.ref)}
              // No eager prefetch: this is a first-time visitor's FIRST-EVER
              // click into studio — a prefetched RSC payload can race the
              // server-side free-grant claim / opener generation that
              // `loadStudioRoom` triggers, briefly showing stale copy even
              // though the underlying data is already correct (a reload
              // always shows the truth). Fetching at click time instead of
              // ahead of time removes the race for exactly the visit that
              // matters most for this feature.
              prefetch={false}
              className="flex min-h-11 items-center gap-3 rounded-xl border bg-card p-3 transition-colors hover:bg-accent/50"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- authorizing route */}
              <img src={c.avatarPath} alt="" className="h-10 w-10 flex-none rounded-full border object-cover" />
              <span className="min-w-0 truncate text-sm font-semibold">{c.name}</span>
            </Link>
          ))}
        </div>
      ) : (
        <p className="mt-6 text-sm text-muted-foreground">
          You don&rsquo;t have any characters yet — create one to start making images.
        </p>
      )}
      <Link
        href="/characters/new"
        className="mt-4 inline-flex min-h-11 items-center rounded-xl border border-dashed px-4 text-sm font-medium text-primary hover:bg-accent/50"
      >
        + New character
      </Link>
      <StudioCommunityShelf community={community} />
    </main>
  );
}
