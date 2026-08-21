import { permanentRedirect } from "next/navigation";

/**
 * `/c` — the character namespace's root (UI URL scheme §11.2: every prefix
 * resolves). Discover IS the character index, so the root 308s there rather
 * than 404ing a visitor who trimmed a shared `/c/<id>` back a segment.
 *
 * A page, not a `redirects()` entry in next.config: the rule is part of the URL
 * scheme the route tree expresses, and keeping it beside the namespace is what
 * stops it drifting from `/t`'s identical one.
 */
export default function CharacterNamespaceRoot(): never {
  permanentRedirect("/");
}
