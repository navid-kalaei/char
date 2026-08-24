import { AppShell } from "@/components/app-shell";

/**
 * The STANDARD app shell for `/chats` and `/chats/import` — the same sidebar +
 * mobile chrome `(app)/layout.tsx` mounts, because these two are ordinary app
 * pages that happen to live in the chats tree (UI URL scheme §14).
 *
 * The gates are NOT here: `../layout.tsx` carries them for the whole tree, so
 * this file is purely the shell (and its sibling `[id]/layout.tsx` is the same
 * shell in `variant="rail"`). `AppShell` is the ONE definition — see
 * docs/architecture/app-shell-and-navigation.md.
 */
export default function ChatsIndexLayout({ children }: { children: React.ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
