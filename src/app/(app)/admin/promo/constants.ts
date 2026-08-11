// Plain module (NO "use client") so both server pages and client panels can
// import real VALUES. A value exported from a "use client" module becomes a
// client-reference in a server component — importing the page size from
// campaign-detail.tsx turned it into undefined → NaN → a failed SQL query.
export const REDEMPTIONS_PAGE_SIZE = 50;
