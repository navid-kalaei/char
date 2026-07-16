import type { MetadataRoute } from "next";

// PWA / installable web app manifest. Next serves this at /manifest.webmanifest
// and auto-injects <link rel="manifest">. Brand: Char, dark theme.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Char",
    short_name: "Char",
    description:
      "AI character chat for adults (18+). Pick a character and start chatting. All characters are AI-generated fiction.",
    start_url: "/",
    display: "standalone",
    background_color: "#0a0a0a",
    theme_color: "#3b82f6",
    icons: [
      { src: "/icon.svg", type: "image/svg+xml", sizes: "any" },
      { src: "/apple-icon", type: "image/png", sizes: "180x180" },
    ],
  };
}
