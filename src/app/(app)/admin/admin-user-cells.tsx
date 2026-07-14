"use client";

/**
 * The per-user derived values + the small presentational pieces the admin users
 * list renders TWICE — once in the mobile card list, once in the desktop table.
 * The two DOM trees stay separate on purpose (a table forces horizontal scroll
 * on a phone), but the *rules* they render must not: before this, the token
 * total, the banned/active badge and the online dot each had two independent
 * inline implementations, free to drift apart.
 */

/** The token counts a user cell needs — structural, so this file stays free of
 *  an import cycle with `admin-users-table` (which imports the cells below). */
export interface UserTokens {
  tokensSent: number;
  tokensReceived: number;
}

/** The one definition of "tokens for this user" — sent + received. */
export function tokensTotal(u: UserTokens): number {
  return u.tokensSent + u.tokensReceived;
}

/** Compact token count: 1234 → "1.2k", 1_200_000 → "1.2M". */
export function fmtTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/**
 * Token counts. Compact "1.2k/900" by default (the mobile card's `<dd>`); with
 * `withArrows`, the desktop table's "↑1.2k ↓900" plus an exact-count tooltip.
 * A zero total renders an em dash in both.
 */
export function TokensCell({
  sent,
  received,
  withArrows = false,
}: {
  sent: number;
  received: number;
  withArrows?: boolean;
}) {
  if (tokensTotal({ tokensSent: sent, tokensReceived: received }) <= 0) {
    return <span className="text-muted-foreground/50">—</span>;
  }
  if (!withArrows) {
    return (
      <>
        {fmtTokens(sent)}/{fmtTokens(received)}
      </>
    );
  }
  return (
    <span title={`${sent.toLocaleString()} sent · ${received.toLocaleString()} received`}>
      <span className="text-muted-foreground">↑</span>
      {fmtTokens(sent)} <span className="text-muted-foreground">↓</span>
      {fmtTokens(received)}
    </span>
  );
}

/** Presence dot: pulsing green when online, an invisible spacer otherwise (so
 *  the name doesn't shift between an online and an offline row). */
export function OnlineDot({ online }: { online: boolean }) {
  return (
    <span
      className={
        online
          ? "h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-500"
          : "h-2 w-2 shrink-0 rounded-full bg-transparent"
      }
      title={online ? "Online now" : undefined}
      aria-label={online ? "Online now" : undefined}
    />
  );
}

/** Banned/active status — colored dot + label, identical in both trees. */
export function BannedStatus({ banned }: { banned: boolean | null }) {
  return banned ? (
    <span className="inline-flex items-center gap-1.5 text-destructive">
      <span className="h-1.5 w-1.5 rounded-full bg-destructive" />
      Banned
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
      Active
    </span>
  );
}
