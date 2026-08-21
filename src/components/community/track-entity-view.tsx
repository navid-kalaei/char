"use client";

import { useEffect } from "react";
import { usePostHog } from "posthog-js/react";
import type { EntityViewProps } from "@/lib/community/analytics";

/**
 * Fires `entity_viewed` once per mount with the §9 entity property contract —
 * mounted by every public community page (first: `/u/[handle]`), rendered by
 * the server component with resolved props so the event carries names, not ids
 * scraped from the URL.
 *
 * PostHog ONLY — deliberately NOT the `recordEvent` dual-fire that
 * `TrackCharacterOpen` uses: `/api/analytics/events` is `withUser`, and this
 * mounts on logged-out-reachable pages, so the mirror would 401 on every
 * visitor view. The server-side sink for public-page traffic is the slice-6
 * view counter (the ranking currency), not the analytics event store.
 */
export function TrackEntityView({ entity }: { entity: EntityViewProps }) {
  const posthog = usePostHog();
  const { entity_kind, entity_id, entity_name, creator_handle } = entity;

  useEffect(() => {
    posthog?.capture("entity_viewed", { entity_kind, entity_id, entity_name, creator_handle });
  }, [posthog, entity_kind, entity_id, entity_name, creator_handle]);

  return null;
}
