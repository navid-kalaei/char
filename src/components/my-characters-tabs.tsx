import { LinkTabs } from "@/components/list-page-header";
import { CHARACTERS_PATH, creatorIdeasUrl } from "@/lib/app-urls";

/**
 * The "My characters" section's two views as sibling PAGES: the roster you
 * chat with (`/characters`) and the ideas you are growing casts from
 * (`/ideas`). One strip, declared once, mounted on both pages — so the two
 * can't drift and each is one tap from the other. The nav's My characters
 * entry already lights on both (`also: [creatorIdeasUrl()]` in `app-nav.tsx`).
 *
 * Why a strip and not a sidebar row: the mobile tab bar is full (three
 * destinations + "+" + More) and ideas are a sub-concern of characters, not a
 * fourth daily loop. Until 2026-10-11 `/characters` instead carried a capped
 * "Your casts" preview above its grid, which pushed the roster below the fold
 * on a phone and mixed "what I have" with "what I'm making".
 */
export function MyCharactersTabs({ active }: { active: "characters" | "ideas" }) {
  return (
    <LinkTabs
      label="My characters sections"
      tabs={[
        {
          key: "characters",
          href: CHARACTERS_PATH,
          label: "Characters",
          active: active === "characters",
          attr: "my-characters:tab:characters",
        },
        {
          key: "ideas",
          href: creatorIdeasUrl(),
          label: "Ideas",
          active: active === "ideas",
          attr: "my-characters:tab:ideas",
        },
      ]}
    />
  );
}
