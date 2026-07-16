import { ImageResponse } from "next/og";

// Social link-preview card (Open Graph). Generated at the edge from code so it
// needs no binary asset and stays in lockstep with the brand. Mirrors the
// gradient + chat-bubble mark of src/app/icon.svg.
export const alt = "Char — AI Character Chat (18+)";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// White chat-bubble mark (transparent background), echoing icon.svg.
const BUBBLE = `<svg viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg">
  <path d="M8 9.5A2.5 2.5 0 0 1 10.5 7h11A2.5 2.5 0 0 1 24 9.5v7a2.5 2.5 0 0 1-2.5 2.5H14l-4.2 3.6A.6.6 0 0 1 8.8 20v-2.1A2.5 2.5 0 0 1 8 16.2z" fill="#fff"/>
  <circle cx="13" cy="13.2" r="1.15" fill="#2563eb"/>
  <circle cx="16.5" cy="13.2" r="1.15" fill="#2563eb"/>
  <circle cx="20" cy="13.2" r="1.15" fill="#2563eb"/>
</svg>`;
const BUBBLE_SRC = `data:image/svg+xml;utf8,${encodeURIComponent(BUBBLE)}`;

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 28,
          background: "linear-gradient(135deg, hsl(217,91%,60%), hsl(217,91%,40%))",
          color: "#fff",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 28 }}>
          <img src={BUBBLE_SRC} width={120} height={120} alt="" />
          <div style={{ fontSize: 132, fontWeight: 700, letterSpacing: "-0.04em" }}>
            Char
          </div>
        </div>
        <div style={{ fontSize: 40, color: "rgba(255,255,255,0.85)" }}>
          Pick a character and start chatting.
        </div>
      </div>
    ),
    { ...size }
  );
}
