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
    // Android paints the installed app's status bar with this. The app is
    // dark-only, so it is the dark --background (222 24% 7%), not brand blue.
    theme_color: "#0e1016",
    // Chrome's install criteria: a 192px and a 512px icon. The maskable one is
    // what Android puts in its launcher shape (else: our icon in a white circle).
    icons: [
      { src: "/icon.svg", type: "image/svg+xml", sizes: "any" },
      { src: "/app-icon/192", type: "image/png", sizes: "192x192", purpose: "any" },
      { src: "/app-icon/512", type: "image/png", sizes: "512x512", purpose: "any" },
      { src: "/app-icon/maskable-512", type: "image/png", sizes: "512x512", purpose: "maskable" },
      { src: "/apple-icon", type: "image/png", sizes: "180x180" },
    ],
  };
}
