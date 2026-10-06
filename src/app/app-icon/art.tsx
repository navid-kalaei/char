import { ImageResponse } from "next/og";

// The ONE drawing of the home-screen icon (src/app/icon.svg's mark, rasterised
// by satori): apple-icon.tsx and the manifest's PNGs (app-icon/[variant]) all
// render through here so the mark cannot drift between platforms.
const BUBBLE = `<svg viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg">
  <path d="M8 9.5A2.5 2.5 0 0 1 10.5 7h11A2.5 2.5 0 0 1 24 9.5v7a2.5 2.5 0 0 1-2.5 2.5H14l-4.2 3.6A.6.6 0 0 1 8.8 20v-2.1A2.5 2.5 0 0 1 8 16.2z" fill="#fff"/>
  <circle cx="13" cy="13.2" r="1.15" fill="#2563eb"/>
  <circle cx="16.5" cy="13.2" r="1.15" fill="#2563eb"/>
  <circle cx="20" cy="13.2" r="1.15" fill="#2563eb"/>
</svg>`;
const BUBBLE_SRC = `data:image/svg+xml;utf8,${encodeURIComponent(BUBBLE)}`;

/**
 * - `"rounded"`: icon.svg's rounded square (rx 7 of 32) on a transparent
 *   canvas — the manifest's `purpose: "any"` icons, drawn like a favicon.
 * - `"full-bleed"`: the gradient fills the canvas, for a platform that applies
 *   its own mask (Apple's corners, Android's `purpose: "maskable"` shapes). The
 *   bubble spans the middle ~33% of the width, well inside the maskable safe
 *   circle (radius 40%).
 */
export function appIconResponse(size: number, shape: "rounded" | "full-bleed") {
  const rounded = shape === "rounded";
  const glyph = Math.round(size * (rounded ? 1 : 118 / 180));
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "linear-gradient(135deg, hsl(217,91%,60%), hsl(217,91%,48%))",
          borderRadius: rounded ? Math.round((size * 7) / 32) : 0,
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- satori renders this to a PNG; next/image does not exist there */}
        <img src={BUBBLE_SRC} width={glyph} height={glyph} alt="" />
      </div>
    ),
    { width: size, height: size }
  );
}
