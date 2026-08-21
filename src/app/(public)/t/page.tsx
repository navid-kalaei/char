import { permanentRedirect } from "next/navigation";

/**
 * `/t` — the tag namespace's root (UI URL scheme §11.2). A tag has no table and
 * therefore no index of its own; Discover's chips are where tags are browsed,
 * so the root 308s to `/` exactly as `/c` does.
 */
export default function TagNamespaceRoot(): never {
  permanentRedirect("/");
}
