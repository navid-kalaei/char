import { appIconResponse } from "./app-icon/art";

// Apple touch icon (home-screen). Full-bleed so it reads well under Apple's
// corner mask. The drawing lives in app-icon/art.tsx.
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return appIconResponse(size.width, "full-bleed");
}
