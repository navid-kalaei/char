// Next's client instrumentation file. The one thing here is the router's
// "navigation started" hook, which feeds the shell's instant tab highlight and
// the top progress bar — see lib/hooks/nav-progress.
import { navigationStarted } from "@/lib/hooks/nav-progress";

export function onRouterTransitionStart(href: string) {
  navigationStarted(href);
}
