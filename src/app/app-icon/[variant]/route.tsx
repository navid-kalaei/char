import { appIconResponse } from "../art";

/**
 * The manifest's install icons (src/app/manifest.ts). Chrome only offers to
 * install a web app whose manifest lists a 192px and a 512px icon, and Android
 * draws an icon without `purpose: "maskable"` inside a white circle.
 *
 * PUBLIC (proxy.ts isPublic): the browser fetches these with no cookie. A
 * fixed set of static images, prerendered at build; any other variant 404s.
 */
const VARIANTS = new Map<string, { size: number; shape: "rounded" | "full-bleed" }>([
  ["192", { size: 192, shape: "rounded" }],
  ["512", { size: 512, shape: "rounded" }],
  ["maskable-512", { size: 512, shape: "full-bleed" }],
]);

export const dynamicParams = false;

export function generateStaticParams() {
  return [...VARIANTS.keys()].map((variant) => ({ variant }));
}

export async function GET(_req: Request, props: { params: Promise<{ variant: string }> }) {
  const { variant } = await props.params;
  const v = VARIANTS.get(variant);
  if (!v) return new Response("not found", { status: 404 });
  return appIconResponse(v.size, v.shape);
}
