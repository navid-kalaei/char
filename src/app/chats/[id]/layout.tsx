import { RailShell } from "@/components/rail-shell";

// The chat ROOM's shell: the forced icon rail (see RailShell) — on phones the
// chat's own art header owns the viewport (no tab bar on chat routes, by design).
//
// GATES LIVE IN `../layout.tsx`, which covers this tree and its `(index)`
// sibling in one place (UI URL scheme §14). This file is only the shell — it is
// the difference between a room and the index, and nothing else. Auth is
// additionally enforced downstream in ChatRoom (requireUserId) and at the edge
// by proxy.ts.
export default function ChatRoomLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <RailShell>{children}</RailShell>;
}
