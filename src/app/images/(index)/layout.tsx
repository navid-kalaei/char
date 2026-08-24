import { AppShell } from "@/components/app-shell";

/**
 * The STANDARD app shell for the `/images` index (My images) — an ordinary app
 * page that lives in the images tree because its sibling `[ref]` needs the rail.
 * The gates are NOT here: `../layout.tsx` carries them for the whole tree.
 */
export default function ImagesIndexLayout({ children }: { children: React.ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
