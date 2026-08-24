import { RailShell } from "@/components/rail-shell";

// The private image VIEWER's shell: the forced icon rail (see RailShell) — the
// same chrome the chat room and the signed-in `/i/<id>` lightbox keep beside
// the viewer, and no mobile chrome (full-bleed on phones).
//
// GATES LIVE IN `../layout.tsx`, which covers this tree and its `(index)`
// sibling in one place (UI URL scheme §14). This file is only the shell.
export default function MyImageLayout({ children }: { children: React.ReactNode }) {
  return <RailShell>{children}</RailShell>;
}
