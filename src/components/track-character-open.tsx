"use client";

import { useEffect } from "react";
import { usePostHog } from "posthog-js/react";
import { recordEvent } from "@/lib/analytics/analytics-events-client";

/**
 * Emits a semantic `character_opened` event whenever a chat surface mounts for
 * a character. Rendered by the (server-side) ChatRoom, so it carries the
 * already-resolved character name — not just the id from the URL.
 *
 * This one event answers three of the tracked questions in PostHog directly:
 *   - which characters were clicked  -> filter to character_opened
 *   - the order they were opened     -> events are timestamped per distinct_id
 *   - opens per character            -> count grouped by character_id
 * Time spent chatting comes from the paired $pageview/$pageleave dwell on the
 * /chat/<id> path.
 */
export function TrackCharacterOpen({
  characterId,
  characterName,
  chatId,
}: {
  characterId: string;
  characterName: string;
  chatId: string;
}) {
  const posthog = usePostHog();

  useEffect(() => {
    const props = {
      character_id: characterId,
      character_name: characterName,
      chat_id: chatId,
    };
    posthog?.capture("character_opened", props);
    // Mirror to our own Postgres store so the admin dashboard owns the data.
    recordEvent("character_opened", props);
  }, [posthog, characterId, characterName, chatId]);

  return null;
}
