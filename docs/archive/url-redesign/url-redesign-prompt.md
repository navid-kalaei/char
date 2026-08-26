# Task: design the ideal browser-URL scheme for Char, and write it into the inventory doc

You are working in the Char repo (Next.js App Router, `src/app/`). Read
`docs/architecture/ui-url-inventory.md` first — it is a verified, ground-truth
audit of all 65 browser-facing pages: every path param with its id format,
every query param each page actually reads, the accepted values, the fallback
behavior, and the conditional renders/redirects. §8 lists the smells already
found. Also read `docs/architecture/url-inventory.md` (the API-first twin) so
your proposal stays coherent with the REST surface.

## Mandate

Propose the URL scheme these pages **should** have. Optimize for one thing
only: **URL quality**. Explicitly not constraints:

- Refactor size — a 65-route rewrite is acceptable.
- Backward compatibility, old-link preservation, SEO continuity, data
  migration, rollout sequencing. Assume every existing URL may simply cease to
  exist. Do not spend a single sentence on "but existing links".
- Effort or risk. Do not water down a correct design to a cheaper one.

Do NOT implement anything. This step produces a document.

## What to judge every URL against

Work through the list below, but treat it as a floor, not a ceiling — add any
dimension you think matters.

1. **Resource modelling.** Does the path name a resource? Is the hierarchy the
   real ownership hierarchy (`/characters/<id>/images`, not a flat sibling)?
   Are collections plural and consistent? Are there verbs in paths that should
   be resources or actions elsewhere?
2. **Path vs query, strictly separated.** Identity and hierarchy belong in the
   path; view state (sort, filter, page, tab) belongs in the query. Find every
   violation in both directions: identity smuggled into a query param
   (`/admin/moderation/item?kind=&id=`), and view state smuggled into a path.
3. **Query params that are actually pages.** `?img=` on `/c/<id>` renders a
   whole lightbox with its own canonical and OG card. Decide which conditional
   renders deserve their own route, and which are correctly a query flag.
   Justify the line you draw.
4. **Naming.** One dialect, platform-wide. Today: `t`, `c`, `h`, `v`, `img`,
   `show`, `tab`, `sort`, `range`, `dir`, `window`, `status`, `type`, `kind`.
   Decide the canonical vocabulary and apply it everywhere, including the
   admin surfaces.
5. **Namespaces.** `/c`, `/p`, `/s`, `/t`, `/u` are single letters; `/library`,
   `/gallery`, `/favorites`, `/inbox`, `/chats`, `/images` are bare nouns at
   the root. Decide whether short public prefixes earn their terseness, whether
   private surfaces should live under a namespace, and whether the root
   namespace is being polluted.
6. **Pages that should split or merge.** e.g. `/characters/new` vs
   `…/new/blank` vs `/characters/ideas/*`; `/chat/<id>` vs `/chat/<id>/<chatId>`;
   `/library` vs `/characters/archived`; the redirect-only shells `/start/<id>`
   and `/studio/<characterRef>`. Where a URL renders a materially different
   page depending on state, say whether that state belongs in the URL.
7. **Filter state that never reaches the URL** — `/settings/usage`,
   `/admin/usage`, `/u/<handle>`'s tabs. Decide what must become URL state to
   be bookmarkable and shareable, and what legitimately should not.
8. **Client-read params** (marked ᶜ in §2): `topup`, `prompt`, `code`,
   `token`, `userId`, `chat`. Several self-strip after hydration. Say which of
   these are legitimate one-shot handoffs and which are real page state that
   must be server-readable.
9. **Id formats.** §1 has short / handle / slug / tagKey / uuid / enum / free
   text. Should there be fewer? `/admin/users/<uuid>` is the last uuid page
   segment; the analytics drilldowns take URI-encoded free text. Also state
   whether page ids and API ids should be the same currency (today: pages use
   short, most APIs use internal uuid).
10. **Canonicalization policy, stated once and applied uniformly.** Slug
    handling, redirect status, which params survive a redirect (today `/c`,
    `/p` and `/t` each answer differently), case, trailing slash.
11. **Error/absence policy, stated once.** When is an unknown id a 404, when a
    fallback-to-default, when a 200 "empty" state? Today `/admin/moderation/item`
    answers 200 for a resource that does not exist, and browse pages swallow
    junk values while `?v=` 404s.
12. **Hash fragments** (§9) — which are correct anchors and which are really
    routes or query state.
13. **Page↔API symmetry.** Where the page path and its API path describe the
    same resource, should they mirror each other?
14. **User expectations** — a URL you can read aloud, edit by hand, guess the
    parent of by deleting a segment, and share without leaking. Call out any
    URL that fails the "delete the last segment and get something sensible"
    test, and any that leaks something private when shared.

## Repo facts you must respect (verify before relying on them)

- **Gates bind to route-group layouts, not to pages.** `(app)`, `(public)`,
  `chat/layout.tsx`, `studio/layout.tsx` each carry auth / 18+ / onboarding
  gating; bare top-level routes self-gate and are allowlisted in
  `src/proxy.ts` (`PUBLIC_PATHS`). **Moving a route between groups changes or
  removes its gate.** For every route you relocate, state which group it lands
  in and which gates it therefore inherits or loses, and whether `proxy.ts`
  needs an edit. See `docs/architecture/auth.md` §13 and CLAUDE.md's
  route-group trap warning.

- **The platform is 18+ only, universally.** `ConsentGate` is mounted in the
  ROOT layout (`src/app/layout.tsx`), not in a route group: every visitor to
  every URL confirms 18+ (session cookie) before seeing content. Consequences
  for the design:
  - `/terms` and `/eighteen-plus` are the only exempt paths
    (`EXEMPT_PATHS` in `src/components/consent-gate.tsx`, matched by **exact
    pathname**) because they must be readable before consenting. Any rename or
    relocation of those two is a change to that list — say so explicitly, and
    do not nest them under a gated group.
  - Do **not** propose an SFW/NSFW URL split, a `?safe=`/`?nsfw=` param, a
    separate namespace for explicit content, or a reduced surface for
    un-consented visitors. There is no non-adult audience to serve. The NSFW
    card treatment on Discover is consent-cookie state, not view state — it
    must not become a URL param.
  - This does **not** relax the route-group warning above: the consent modal is
    root-level, but the stored-birthdate minor lockout (`isMinor` →
    `/eighteen-plus`) is enforced per-layout in four places, so a relocated
    route can still lose it.

- URLs are minted only through central builders (§10): `lib/community/urls.ts`,
  `lib/app-urls.ts`, `lib/auth/auth-paths.ts`. A redesign is a change to those
  files plus `proxy.ts`, `sitemap.ts`, `robots.ts`, the `/og/<kind>/<id>` route
  (its `kind` set may need to change), and the emails/webhooks/share intents
  listed in `url-inventory.md` §8.
- `AppNav` is mounted in three places; navigation entries are URLs too.
- Verify every behavioral claim against the source before you assert it. If the
  doc and the code disagree, trust the code and say so. Never invent a page,
  param, or behavior — if you are unsure, mark it explicitly as unverified.

## Deliverable

Edit `docs/architecture/ui-url-inventory.md` in place. **Leave §1–§10 intact** —
they are the record of what ships today. Append these sections:

**§11 — Principles.** The 8–15 rules the target scheme obeys, each one
falsifiable (a reader must be able to point at a URL and say "that breaks rule
6"). Include the canonical vocabulary for query params, the id-format policy,
the canonicalization policy, and the 404-vs-fallback policy.

**§12 — The target map.** Every URL in the proposed scheme, grouped as in §2,
same three columns (URL · page · accepts). This is the "what it should look
like" screen.

**§13 — Migration table.** One row per **current** URL, all 65, in §2 order —
completeness is mandatory, and I will check the count:

| current URL | target URL | change | why |

`change` ∈ `keep` / `rename` / `move` / `split` / `merge` / `delete` /
`param→path` / `path→param` / `param rename`. `why` cites the §11 rule number
and, where relevant, the §8 smell number. A row whose verdict is `keep` still
needs a one-line why.

**§14 — New URLs the scheme requires** that have no page today (routes created
by a split, an extracted lightbox, a promoted tab, a missing index), each with
what it renders and which route group/gate it belongs to.

**§15 — Judgement calls.** Every place you weighed two defensible designs:
name both, say which you chose and why. Include the ones you decided *not* to
change, and why the current design already wins. Also list anything you could
not verify in the code.

**§16 — Blast radius.** For the whole proposal, the files that must change:
builders, `proxy.ts` allowlist, `ConsentGate`'s `EXEMPT_PATHS`,
layouts/route groups per moved route, OG kinds, sitemap/robots, nav, emails and
outbound links, and the guard tests (`test:community-urls`, `test:route-guard`).
Not a schedule — an inventory.

## Style

Terse and specific. Every claim names a URL or a file. No hedging, no
"consider possibly". Where you recommend a change, state the recommendation as
a decision, not as an option. Tables over prose. Do not pad §15 with fake
dilemmas — if a call was obvious, it is not a judgement call.
