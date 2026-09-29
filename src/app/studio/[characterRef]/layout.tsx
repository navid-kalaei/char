import { RailShell } from "@/components/app-shell";

// The studio SESSION's shell: the forced icon rail — the canvas owns the
// viewport and draws its own mobile header (← + picker). Gates live in
// `../layout.tsx`; the home's full shell is `../(index)/layout.tsx`.
export default function StudioSessionLayout({ children }: { children: React.ReactNode }) {
  return <RailShell>{children}</RailShell>;
}
