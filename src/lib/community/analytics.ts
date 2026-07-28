/**
 * The entity property contract for community product analytics (architecture §9).
 *
 * Every public page mounts `TrackEntityView` (components/community/) with these
 * props, and every later funnel event (`published`, `visitor_started_chat`,
 * `fork_created`, …) spreads the SAME shape — `entity_id` is the stable
 * aggregation key, `entity_name` view-time denormalization for readable
 * dashboards. One declaration here; nothing hand-retypes it (rule 11).
 *
 * Client-safe pure leaf (types + one derived list) — safe in the client bundle.
 */

import { COMMUNITY_TARGET_KINDS } from "@/lib/community/types";

/**
 * What kind of thing a public page shows. Derived from the master target-kind
 * union (one list, rule 5) plus three PAGE-level entities that are not social
 * targets:
 *
 *  - `profile` — its reportable UGC facet is the `bio` target kind;
 *  - `gallery` — the one global browse surface (slice 6c); `entity_id` is the
 *    active sort, so the funnel can tell "Top" traffic from "New" traffic;
 *  - `tag` — `entity_id` is the normalized tag key (`tagKey()`), which is what
 *    makes "which tags do people actually browse" answerable. Tag pages are the
 *    long tail: nothing else in the program says which doorways get used.
 */
export const ENTITY_KINDS = ["profile", "gallery", "tag", ...COMMUNITY_TARGET_KINDS] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

export interface EntityViewProps {
  entity_kind: EntityKind;
  /** Stable aggregation key: the public id (profile: the userId — §4's `bio` convention). */
  entity_id: string;
  /** View-time denormalized display name. */
  entity_name: string;
  /** The creator's @handle, or null when attribution has no handle to show. */
  creator_handle: string | null;
}
