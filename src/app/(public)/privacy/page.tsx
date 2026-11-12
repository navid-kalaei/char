import type { Metadata } from "next";
import { Page, PageTitle } from "@/components/page";
import { PublicShell } from "@/components/public-shell";

export const metadata: Metadata = {
  title: "Privacy — Char",
  description: "What Char keeps, and what a private chat doesn’t.",
};

/**
 * The privacy page. Slice 1 of private chats ships only the section the chat
 * room links to (`#memory`); the rest is written when the encryption slice
 * lands. Static copy, so no `force-dynamic` and no data reads. Deliberately NOT
 * in sitemap.ts yet, and it claims only what slice 1 does (summaries and
 * searchable copies are not kept); the §11.1 "readable copy" wording returns
 * with the encryption slice.
 */
export default function PrivacyPage() {
  return (
    <PublicShell>
      <Page width="3xl" className="px-4 sm:py-12">
        <PageTitle>Privacy</PageTitle>
        <div className="mt-8 space-y-8 text-sm leading-relaxed text-muted-foreground">
          {/* #memory: every "Why?" in a private chat links here
              (PRIVACY_MEMORY_PATH, lib/app-urls.ts) — keep the id if this moves. */}
          <section id="memory" className="scroll-mt-20">
            <h2 className="text-lg font-semibold text-foreground">
              Private chats and long-term memory
            </h2>
            <p className="mt-2">
              Private chats don’t use long-term memory. Your character follows the recent
              conversation as usual, but in a very long chat it will stop remembering the
              earliest parts.
            </p>
            <p className="mt-2">
              Memory works by keeping summaries and searchable copies of a chat on our servers.
              A private chat keeps none of those.
            </p>
          </section>
        </div>
      </Page>
    </PublicShell>
  );
}
