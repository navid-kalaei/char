// The per-visit 18+ consent cookie. Session-scoped (no Max-Age/Expires →
// cleared when the browser closes), set client-side by ConsentGate on Accept
// and read server-side (root layout decides whether the modal is in the SSR
// HTML; Discover withholds NSFW cards from the payload until it's present).
//
// Lives here — NOT in consent-gate.tsx — because a constant exported from a
// "use client" module becomes an unusable client REFERENCE when imported into
// a server component (cookieStore.get(ref) silently misses).
export const CONSENT_COOKIE = "char_consent";
