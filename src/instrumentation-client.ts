// Next's client instrumentation file. The one thing here is the router's
// "navigation started" hook, which feeds the shell's instant tab highlight,
// the top progress bar and the page body's view transition — see
// lib/hooks/nav-progress.
import { navigationStarted, type NavigationType } from "@/lib/hooks/nav-progress";

export function onRouterTransitionStart(href: string, navigationType: NavigationType) {
  navigationStarted(href, navigationType);
}
