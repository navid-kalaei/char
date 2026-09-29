import { AppShell } from "@/components/app-shell";

/**
 * The STANDARD app shell for the studio home (`/studio`): it is a tab-bar
 * destination, so it needs the mobile header + tab bar a rail page lacks (on a
 * phone the rail left it with no way out). Gates live in `../layout.tsx`; the
 * session's rail is `../[characterRef]/layout.tsx` — the `/chats` split.
 */
export default function StudioIndexLayout({ children }: { children: React.ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
