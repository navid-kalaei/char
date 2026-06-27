import { ImageResponse } from "next/og";

// Apple touch icon (home-screen). Full-bleed gradient + white chat bubble so it
// reads well under Apple's corner mask. Matches src/app/icon.svg.
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

const BUBBLE = `<svg viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg">
  <path d="M8 9.5A2.5 2.5 0 0 1 10.5 7h11A2.5 2.5 0 0 1 24 9.5v7a2.5 2.5 0 0 1-2.5 2.5H14l-4.2 3.6A.6.6 0 0 1 8.8 20v-2.1A2.5 2.5 0 0 1 8 16.2z" fill="#fff"/>
  <circle cx="13" cy="13.2" r="1.15" fill="#2563eb"/>
  <circle cx="16.5" cy="13.2" r="1.15" fill="#2563eb"/>
  <circle cx="20" cy="13.2" r="1.15" fill="#2563eb"/>
</svg>`;
const BUBBLE_SRC = `data:image/svg+xml;utf8,${encodeURIComponent(BUBBLE)}`;

export default function AppleIcon() {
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
        }}
      >
        <img src={BUBBLE_SRC} width={118} height={118} alt="" />
      </div>
    ),
    { ...size }
  );
}
