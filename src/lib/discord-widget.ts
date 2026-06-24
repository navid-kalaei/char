// Server-side fetch of Discord's public widget API for the community
// showcase (docs/growth/SOCIAL_GROWTH_DISCORD.md §2.3). Requires the server widget
// to be enabled in Discord's server settings.

/** Hide the strip when the count would be embarrassing social proof. */
const ONLINE_FLOOR = 20;

/** Bound a cold-cache render: a hung Discord API must never stall the page. */
const WIDGET_TIMEOUT_MS = 2500;

/**
 * Online member count from Discord's widget API, or null for every failure
 * mode: env unset, fetch error/timeout, non-OK (403 = widget disabled,
 * 404 = bad guild id), malformed JSON, or a count below the floor. Callers
 * render nothing on null — never a spinner, never an error.
 *
 * Successful responses sit in the fetch Data Cache for 5 minutes (per-fetch
 * `revalidate` works even under a force-dynamic route; failures aren't
 * cached, but each retry is bounded by the timeout).
 */
export async function getDiscordOnlineCount(): Promise<number | null> {
  const guildId = process.env.DISCORD_GUILD_ID;
  if (!guildId) return null;
  try {
    const res = await fetch(
      `https://discord.com/api/guilds/${encodeURIComponent(guildId)}/widget.json`,
      { next: { revalidate: 300 }, signal: AbortSignal.timeout(WIDGET_TIMEOUT_MS) }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { presence_count?: unknown };
    const count = data.presence_count;
    return typeof count === "number" && count >= ONLINE_FLOOR ? count : null;
  } catch {
    return null;
  }
}
