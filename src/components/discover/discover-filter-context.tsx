"use client";

import { createContext, useContext } from "react";

export interface DiscoverFilterApi {
  /** The trait/tag currently filtering the catalog, or null. */
  activeTag: string | null;
  /** Toggle a trait/tag filter on or off (clicking the active one clears it). */
  toggleTag: (tag: string) => void;
}

/**
 * Lets a deeply-nested trait chip drive the Discover filter without prop
 * drilling through the server-rendered hero/rows. The provider is the client
 * <DiscoverBrowser>; chips rendered inside its (server) children still hydrate
 * as descendants of the provider, so they read this context fine.
 */
export const DiscoverFilterContext = createContext<DiscoverFilterApi | null>(null);

/** Returns null when a chip is rendered outside a provider, so it can degrade
 *  to a static label rather than a dead button. */
export function useDiscoverFilter(): DiscoverFilterApi | null {
  return useContext(DiscoverFilterContext);
}
