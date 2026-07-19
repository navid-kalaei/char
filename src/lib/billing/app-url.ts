/** Base app URL for outbound links (Stripe return URLs, low-balance emails),
 * trailing slash stripped so callers can append a path. APP_URL wins, then
 * BETTER_AUTH_URL (check:env-required in prod), then the dev localhost. */
export function resolveAppUrl(): string {
  return (
    process.env.APP_URL ||
    process.env.BETTER_AUTH_URL ||
    "http://localhost:3000"
  ).replace(/\/$/, "");
}
