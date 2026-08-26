# Design brief — Community layer (character pages, published chats, images, profiles)

Audience: UI/UX designer. Scope: design deliverables only; engineering notes are
flagged where they constrain the design. Platform is 18+ only; all of this is
public-facing content.

The epics share one theme: **turning private creations into public,
browsable, reactable content — irreversibly — and closing the loop so the
publisher comes back.** Design the irreversibility pattern and the reaction
system once, reuse everywhere.

## How to work through this document (suggested design order)

Epic letters are reference labels, not a sequence. The epics compose the
shared components (listed at the bottom), and Epic A is the *assembly* of
almost everything else — design the parts before the whole:

1. **Foundations** — the shared visual language everything mounts:
   attribution chip (cross-cutting 3; needs the name model, D1), reaction
   bar (C1), irreversibility modal (cross-cutting 1), tombstone/removed
   placeholders (cross-cutting 8 + 4), shared comments component (A5).
2. **Identity** — Epic D: registration handle step, profile page, bio.
3. **Personas** — Epic I: it gates chat publishing, so it comes before B.
4. **Chat publishing & forking** — Epic B: publish modal (composes the
   foundations + persona gate), read-only page, fork flows.
5. **The character page** — Epic A, plus C2 (image publish) and Epic H
   (remix): the anchor page assembled from everything above.
6. **Browsing & loops** — Epic F (gallery), G (favorites), E (inbox),
   clickable tags (cross-cutting 7), OG cards (cross-cutting 6).
7. **Admin** — Epic J: queue and cascade flows; internal-facing, last.

Each phase is shippable design work on its own; later phases only consume,
never rework, earlier ones.

---

## Epic A — Character page (`/c/[id]`)

One page per public character. This is the anchor page everything else links to.
Goal: highly engaging — a visitor should want to start a chat within 10 seconds.

Sections to design (order/layout is the designer's call):

1. **Hero / identity** — portrait, name, tagline, creator attribution (links to
   their profile, Epic D), tags, headline stats (chats started, reactions,
   remixes), and the character's **reaction bar** (C1 — characters are
   reactable like personas; placement is the designer's call, hero or
   nearby). Primary CTA: **Start chat** — always visible (sticky on scroll?).
2. **About** — description/personality summary, greeting preview. Note: raw
   character cards are long and prompt-like; design for a curated/truncated
   presentation with expand, not a wall of text.
3. **Version history** — characters already have revisions (lineage). Show a
   timeline of versions: what changed, when, by whom — and **every version is
   chattable**: each timeline entry offers "Chat with this version" alongside
   viewing its card as it was. The hero CTA always starts the *latest*
   version; the current version is visually marked. Chats record which
   version they used, but stats/rankings aggregate at the character level so
   versions don't fragment the character's standing.
4. **Image gallery** — images of the character, each with the reaction bar
   (Epic C). Lightbox view, with the shared comments component (A5) inside
   the lightbox. Publish-image entry point for eligible users.
   **Creator curation:** the character's creator can **hide** any image from
   this page (a quiet "hidden by creator" state in their own management
   view). The image survives in the global gallery (F) and the publisher's
   profile (D) — the character page reflects its creator's taste, but
   nobody's work is destroyed. Violations go through report/moderation, not
   hiding.
5. **Comments** — comments on the character. Needs: composer, sort (top/new),
   report action, deleted/moderated placeholder state, empty state. Design
   this as the **shared comments component** — it also mounts on published
   chat pages (B2) and the image lightbox (A4 / Epic F). One component,
   three surfaces.
6. **Public chats** — shelf/list of published chats featuring this character
   (Epic B): title, author, length, reaction count, view count, "read"
   affordance. Sort chips: **Top** (reactions) / **Most viewed** / **New**.
7. **Message highlights** — the most-reacted messages across public chats,
   surfaced as quotable cards (ranked by reaction count; a **Most viewed**
   filter shows the most-read chats' peaks as an alternate lens). Each card
   has two actions: read it in context (opens the published chat at that
   message) and **Branch from here** (the fork-from-message flow, B3) —
   highlights are playable entry points, not just quotes.

States: logged-out visitor (page is public; interactions prompt sign-in),
empty gallery / no chats / no comments yet, character with only one version.

---

## Epic B — Chat publishing & forking

### B1. Publish flow (from a user's own chat)
- Entry point: chat header ⋯ menu.
- **Irreversibility modal** — this is the critical design moment. The user
  must see and explicitly agree to the consequences (checkbox or typed
  confirm — not a reflex click):
  - Publishing is permanent — it can never be made private again.
  - Deleting later removes the content but leaves an **attributed tombstone**
    (cross-cutting 8): the record that you published it, with your name,
    stays forever.
  - Exactly what becomes visible: the full transcript including the user's
    own messages, and the **persona** used (shown as a chip in the modal —
    see the persona gate below).
- **Anonymous toggle** — attributed by default, with a "publish anonymously"
  option. Anonymous chats show "Anonymous" instead of the attribution chip
  and never appear on the publisher's profile.
- **Persona gate** — a chat can only be published if its character is public
  and its persona is published (Epic I). If the persona isn't public yet, the
  flow includes publishing it as an inline step, not a dead-end error.
  ⚠ Anonymity tension: on an anonymous publish, the persona appears as an
  unlinked snapshot (name + avatar only, no link to its page) — a linked
  persona would deanonymize the publisher.
- Ask for a title (+ optional description).
- Post-publish state: "Published" badge on the chat in the user's own list,
  with a link to the public page. No unpublish control exists — don't design
  one. A **Delete** control exists and leads to the tombstone flow.
- **Metadata stays editable after publish**: title and description are
  presentation, not content — the transcript is what's frozen. (Same rule
  everywhere: published versions are immutable, page presentation is
  editable.)

### B2. Read-only published chat page
- Transcript view of the chat: distinct visual identity from the live chat room
  so "read-only" is unmistakable (no composer; reading-focused layout).
- Per-message reactions (shared system, Epic C) — this is what feeds the
  "message highlights" on the character page.
- Header: character (links to Epic A), publisher (links to Epic D) — or
  "Anonymous" with no link — the persona chip (links to its page, Epic I;
  unlinked snapshot on anonymous chats), and stats (views, reactions, forks).
- Primary CTA: **Fork & continue** (from the end). Each message also carries a
  quiet **Branch from here** affordance (revealed on hover/tap alongside the
  reaction bar) — forking from any point, not just the end (B3).
- **Continuations section** (below the transcript): public forks of this chat
  — "this story continued 12 ways →" — each entry showing the forker, where
  they branched, and length. Rewards the publisher with visible impact and
  gives readers more to read. Only *published* forks appear here; private
  forks only increment the count. Empty state: a nudge to be the first to
  branch it.
- **Comments** — the shared comments component (A5), below the transcript
  alongside Continuations.

### B3. Fork flow (from the end, or from any message)
- Forking copies the published transcript **up to the chosen message** into
  the visitor's own sessions and drops them into a live chat at that point,
  ready to type. "Fork & continue" is just the branch-point-equals-last-message
  case — one flow, one design.
- Design: a brief confirm/preview step ("You'll continue this story privately
  as yourself — persona/model are yours"; when branching mid-chat, show the
  chosen branch point), then straight into the chat room.
- The fork pins the **character version the chat was made with**, not the
  latest — story consistency over freshness. (Versions are already immutable
  snapshots, so this is also the cheap path.)
- Provenance: the forked chat shows "forked from …" linking back; the published
  chat's fork count increments. Forks are private by default (they're just
  normal chats) — publishing a fork later goes through the normal B1 flow and
  lands it in the parent's Continuations section.

---

## Epic C — Images: publishing & reactions

### C1. Reaction system (design once, use everywhere)
- Applies to: images, published-chat messages, characters, and personas
  (their pages carry the reaction bar). Comments do **not** get reactions in
  v1 — report is their only interaction.
- Set: like/heart + a small curated anime-flavored emoji set (e.g. 5–7 total —
  designer picks; keep it closed, not a full emoji picker). Since pinned by
  engineering (architecture §4): ❤️ 🔥 😂 😭 😳 👀 — use this set in hi-fi.
- Components: compact reaction bar with counts, tap-to-react, picker popover,
  "reacted" state. One-reaction-per-emoji-per-user.
- **Reactions are counts-only**: nobody can see who reacted (you see your
  own "reacted" state). On an intimate 18+ platform, attributed reactions
  chill engagement — no reactor lists anywhere.

### C2. Publish an image
- **Generated-only:** only images created by the in-app generator can be
  published — no uploads (v1). Known provenance, coherent style, and a far
  safer moderation surface; it also means every image carries an
  **explicit/safe flag stamped at generation time** (the pipeline knows the
  model/prompt), which the OG cards rely on (cross-cutting 6).
- Users can publish a generated image **of a public character** (own character
  must be published first — or is already public). Entry points: image
  generation result, and the character page gallery.
- Same **irreversibility modal pattern as B1** (shorter copy, same visual
  language): permanent, attributed to you.
- Published image appears in: character gallery (A4), the publisher's
  profile (D), and the global gallery (F).

---

## Epic D — Public user profiles (`/u/[handle]`)

- Shows only published content — nothing private ever appears here.
- Header: avatar, display name + @handle (D1), join date, headline counts,
  and a **short bio** — one free-text line (~160 chars) plus one optional
  link. Report affordance applies to it like any UGC.
- Tabs: **Characters** (published), **Chats** (published), **Images**,
  **Personas** (published, Epic I).

### D1. Names: permanent @handle + changeable display name
- Two-part name model (Discord/X-style):
  - **@handle** — chosen at registration, **permanent**, drives `/u/[handle]`
    and anchors attribution. Clear warning at registration: "choose
    carefully, this cannot be changed later," positioned to be read before
    confirming. Permanence means URLs and attribution never break or get
    impersonated via renames.
  - **Display name** — decorative, changeable anytime in profile settings
    (spaces/emoji allowed). Defaults to the handle.
- **Attribution chips always pair both** — "*Display Name* @handle" — so a
  changed display name can never impersonate or confuse; the handle is the
  stable identity.
- Registration: handle step with inline availability check (taken/invalid
  states + suggestion when taken); display name optional, skippable.
- Existing users (pre-feature) need the same step as a one-time prompt on
  next visit — design the same component to work in both contexts.
- Two modes: visitor view, and own-profile view (adds edit affordances for
  avatar/display name; everything else is managed at the source content).
- **Public avatars are platform-generated** (provenance gate, architecture
  §10.2): the profile avatar is picked from the user's generated images —
  no upload; without one, a neutral/initials chip renders.
- Empty states per tab; a profile with zero published content should still
  look intentional, not broken.

---

## Epic E — Minimal notifications inbox

The retention loop: publish → someone reacts/forks/comments → you come back.
Without it, publishing is shouting into the void. Deliberately minimal:

- A bell in the app chrome with an unread badge, opening a plain reverse-
  chronological list. No push, no email, no settings screen.
- Event types (all link to their target): someone **reacted** to your
  image/message/character/persona, **commented** on your character, chat, or
  image,
  **forked** your chat, **published a fork** of your chat (it appeared in
  your Continuations), **remixed** your character, **published a remix** of
  your character (H5), a character you use **published a new version**
  (the update offer, architecture §10.4), or **removed** your
  content via moderation (with reason category, J3).
- Design: aggregated entries ("3 people reacted to …") so a popular item
  doesn't flood the list; read/unread state; empty state.

---

## Epic F — Global image gallery (dedicated page + sidebar entry)

The low-commitment, infinite-scroll browsing surface: all published images
across all characters. Complements Discover rather than competing with it —
Discover ranks *who to talk to*, the gallery ranks *what's worth looking at*.

- **Layout:** masonry/justified grid, infinite scroll, sort chips
  (**Top / New** — same sort vocabulary as A6). No new primitives — this is
  the Epic A4 grid + lightbox + reaction bar (C1) at global scale.
- **Lightbox additions at global scale:** character attribution chip and a
  **Start chat** CTA — every image is a funnel into a chat, not a dead end.
  Publisher attribution links to their profile (D).
- **Sidebar:** a dedicated entry in the main sidebar (name it something more
  evocative than "Images" — designer's call).
- **Launch gating:** design it now, but the sidebar entry ships only once
  there's enough published volume (or with curated seed content) — a global
  gallery with 15 images signals a dead platform. Per-character galleries
  (A4) have no such threshold.
- **Moderation note:** this is the most exposed UGC surface in the app — the
  storefront. Report affordance (cross-cutting 4) is mandatory here, and the
  page raises the stakes on moderation response time.

---

## Epic G — Favorites (private saves)

A private, zero-social-pressure save action — the lowest-friction interaction
in the app, and what gives lurkers (always the majority) a reason to return.

- **Action:** a star "Favorite" toggle on characters, published chats, and
  images. **Private** — no counts shown to anyone, never appears on profiles,
  no notification to the creator. This is the deliberate opposite of a
  reaction (public, counted, C1); the two must be visually distinct — star
  for favorite, heart/emoji for react — and must not sit so close together
  that users tap the public one meaning the private one.
- **Surface:** a "Favorites" page (sidebar or profile own-view) with one tab
  per content type, sorted by recently saved. Empty state teaches the star.
- Naming: "Favorites" over "Bookmarks" — warmer, and the convention in
  anime-art communities. If star-vs-heart proves confusable in design, fall
  back to "Saved" + bookmark icon, which has no collision.

---

## Epic H — Character remix

The character-equivalent of forking a chat: **Remix** on any public character
gives the user their own editable copy, private until published, with
permanent "remixed from" attribution. This is the on-ramp that turns
chat-only users into creators — editing an existing character is a
five-minute act where creating from scratch is a blank page.

### H1. Remix action
- **Remix** button on the character page (secondary to Start chat). Copies
  the character into the user's own editable characters and opens the editor.
- Provenance is recorded at remix time and is permanent, **including the
  source version** — lineage shows "remixed from *Original* v3", and the
  original's later edits never reach the remix. (Multiple remixes of the same
  character are legitimate — no dedup here, unlike Epic I's persona copy.)

### H2. Publishing a remix — distinctness gate
A remix cannot be published with the original's name **and** avatar — every
published remix must be tellable-apart at a glance.

- The publish flow shows a side-by-side card: *your remix vs. the original*.
- On a duplication hit, resolution happens **inline in the same modal** —
  never a dead-end error:
  - **Name:** edit in place, with a one-tap suggestion (e.g. "*Name* — *User*'s
    remix").
  - **Avatar:** an inline picker pops up offering (a) generate a new avatar
    (image generator pre-seeded with the character), or (b) pick from the
    user's existing images of it. One tap to apply, back to publishing.
- **Speed is the design constraint:** this is the moment users abandon.
  Target: a duplication hit adds one screen and a few taps, not a detour.
  Generation must show progress in-modal and never block the user from
  choosing the pick-existing path instead.

### H3. Distinguishability in browsing
- Every remix carries a compact, non-optional **remix badge + attribution
  chip** ("↗ remix of *Original* by *Creator*") — on Discover cards, gallery
  lightbox, and its own page hero. On dense grids it may shrink to a corner
  glyph with detail on hover/tap, but it is never absent.
- When an original and its remixes would rank in the same grid, **stack
  variants**: show the best performer with a "+3 variants" affordance instead
  of near-identical cards flooding a row.

### H4. Lineage (the fork path, made visible)
- Character page gets a **Lineage** section — distinct from Version history
  (A3, your own edits over time; lineage is the cross-user tree):
  "*This character* ← remix of *Parent* ← original *Origin*". Deep chains
  collapse the middle ("via 3 remixes"); origin and parent always show.
- The original's page gets the mirror: a **Remixes shelf** ("remixed 14
  times →") listing published descendants — the same component pattern as the
  Continuations section on published chats (B2).

### H5. When a remix outgrows the original
Don't fight it — rank every character on its own merit. The design job is
that the original creator still *wins* when it happens:
- The popular remix permanently advertises its origin (H3 badge), funneling
  traffic back up the chain.
- The original's page shows **family stats** ("14 remixes, 12k chats across
  the family"), and the origin creator's profile headline numbers include the
  downstream aggregate — "look what I started" instead of "I got robbed".
- Remix events feed the notifications inbox (Epic E): "someone remixed your
  character", "someone published a remix of your character".

---

## Epic I — Public personas

Published chats show the persona, so personas become publishable objects in
their own right — the same lifecycle as characters, in miniature. A chat can
only be published if its persona is published (B1's persona gate), so this
epic is a **prerequisite** for chat publishing, not an add-on.

- **Publish flow:** same irreversibility pattern (cross-cutting 1) — what
  becomes visible (name, avatar, description), permanent, attributed,
  tombstone-on-delete (cross-cutting 8). The avatar is public imagery, so
  the provenance gate applies (architecture §10.2): generate one inline
  (prompt derived from the persona) or publish avatar-less (neutral chip) —
  never a dead-end.
- **Versioning is compulsory.** Publishing a persona publishes an immutable
  **version** — the character model exactly. Later edits create new versions;
  published versions never mutate. Published chats **pin the persona version
  they were made with** (same rule as character pinning, B3), so an author
  editing their persona can never silently rewrite how existing published
  chats read. Persona page shows a version history (mirror of A3).
- **Persona page** (lighter than a character page): avatar, name,
  description, creator attribution, reaction bar (C1), and a shelf of
  published chats featuring it. Primary CTA: **Use this persona** — copies it
  into the viewer's own personas with "based on" attribution.
- **"Use this persona" is idempotent.** The copy records its source (persona
  + version), so the CTA is stateful: never copied → *Use this persona*;
  already copied → *In your personas → open*. Tapping never silently creates
  a duplicate — provenance, not name-matching, is the dedup.
- **Upstream updates are an offer, never a push.** When the source publishes
  a newer version, the user's copy shows an *Update available (v3)*
  affordance: unedited copy → one-tap update; edited copy → ask (apply as
  new version / keep mine / save as separate copy). A local customization is
  never clobbered by the original author.
- **Appears in:** the publisher's profile Personas tab (D), and as the
  linked persona chip on published chats (B2) — except anonymous chats,
  where it shows as an unlinked snapshot (see B1's anonymity tension).
- States: tombstoned persona (deleted after publish — chats that showed it
  keep the snapshot), empty published-chats shelf.

---

## Epic J — Admin moderation queue

The report affordance (cross-cutting 4) needs a receiving end: an admin
surface where reports are seen and actioned. With instant publishing
(decision 10), this queue **is** the moderation system — its response time
is the platform's safety story.

### J1. Reporting side (user-facing)
- Report modal: a closed reason list — e.g. *underage content, non-consensual
  content, harassment/hate, spam/scam, other (+ short text)* — one tap +
  confirm. Reporting is available on every UGC surface (character, chat,
  individual published-chat message, image, persona, comment, bio).
- After reporting: quiet confirmation. No public "reported" marker.
  (Reporter-side self-hide of the item is deferred to v2.)

### J2. Queue (admin-facing, lives in the existing /admin area)
- **One row per reported item**, not per report: target preview, content
  type, report count, top reason, age of oldest unresolved report. Sort:
  most-reported / oldest-waiting. Filters: type, reason, status
  (open/resolved).
- **Detail view:** the content in context (rendered as users see it), all
  report reasons/notes, the author with their moderation history (prior
  removals/strikes), and links to the live page.
- **Actions:** *dismiss* (reports resolved, content stands), *remove content*
  (→ the "removed by moderation" placeholder from cross-cutting 4; chains
  survive as with tombstones), *ban user* (account locked; their published
  content tombstones per cross-cutting 8). Every action is audit-logged
  (who, what, when, which reports it resolved).
- States: empty queue, already-deleted-by-author target (reports auto-resolve
  with a note).

### J3. Removal cascade (what "remove content" means per type)
Principle: **cascade what contains the violation, scrub what merely displays
it, flag what derived from it.**

- **Image** → just the image; its comments and reactions go with it.
- **Chat** → the chat; its message highlights disappear from character pages;
  **published forks are auto-flagged** into the queue (marked "parent
  removed") — they embed the parent transcript but may have diverged, so
  human eyes, not blind cascade. Private forks are untouched.
- **Character** → **full cascade**: its images and the published chats
  featuring it are removed together (a removed character usually *is* the
  violation, and everything depicting it carries it). Public remixes are
  auto-flagged, not auto-removed.
- **Persona** → **admin picks the depth** in the removal dialog, because the
  containment depends on what violated:
  - *Scrub only* — violation is the avatar/description: the persona chip in
    published chats flattens to a neutral "User" state; chats stand.
  - *Scrub + cascade* — violation is the name (which is woven through
    transcript text and can't be reliably redacted): featuring chats are
    removed like the character cascade.
- **Visibility of removals:** removed items vanish from all browse surfaces
  (grids, shelves, galleries) — placeholders would read as a dying platform.
  The "removed by moderation" placeholder appears only where structure
  demands it: direct URLs and chain rows (lineage, continuations). The
  author is notified via the inbox (Epic E) with the reason category.
- Each cascade executes as **one audit-logged action** listing everything it
  removed/flagged.

Deferred to v2: reporter feedback notifications ("your report was actioned"),
reporter-side self-hide of reported items, automated triage/filters,
warn/strike escalation ladders, appeal flow.

---

## Cross-cutting systems (design as shared components)

1. **Irreversibility pattern** — one modal design used for publishing chats,
   images, characters, and personas. Consistent iconography/copy structure so
   users learn it.
2. **Reaction bar** — Epic C1, shared across surfaces.
3. **Attribution chip** — avatar + name linking to profile; used on characters,
   chats, images, comments — **including Discover cards**: every card on the
   Discover grid shows the creator's name, clickable through to their profile
   (Epic D). This is the main discovery path *into* profiles.
4. **Report action & the publish gate** — publishing is **instant** for every
   content type (character, chat, image, persona): no pre-approval queue;
   moderation is report-driven. Admin curation survives as the *Featured*
   editorial layer, not a gate. Therefore every piece of public UGC
   (character, chat, individual published-chat message, image, persona,
   comment, bio) needs a report affordance
   + a "removed by moderation" placeholder state. Reports land in the admin
   moderation queue (Epic J), where admins dismiss, remove, or ban.
5. **Sign-in prompts** — logged-out users can browse all public pages; any
   interaction (react, comment, fork, start chat) prompts sign-in in place.
6. **Share/OG cards** — every public page (character, chat, image, persona,
   profile)
   gets a designed link-preview card (one template per surface: portrait/
   image, title, attribution, headline stat) plus an in-page Share action.
   This is the only piece that grows the audience *outside* the app.
   **The Share action** is a button on all five public surfaces (character
   page header, published-chat header, image lightbox, persona page header,
   profile header)
   opening a share sheet: **Copy link**, **X/Twitter**, **Reddit**, and on
   touch devices the native share sheet (Web Share API) — which is also how
   Discord/Telegram/etc. are reached, since they have no web share URL; on
   desktop, Copy link covers them. Desktop: popover anchored to the button;
   mobile: bottom sheet. Copy link needs a "link copied" confirmation
   state. The shared URL is always the public page URL — what recipients
   see is the OG card, so sharing is always allowed; the explicit-content
   protection lives entirely in the blurred-card variant below.
   **Explicit content never appears in a card:** cards are seen off-site by
   people who haven't passed the 18+ consent gate, and explicit previews
   violate host-platform rules. Content flagged explicit (at generation
   time, C2) gets the **blurred-image card** — the real image under a heavy
   blur with logo/title overlay (Civitai-style: enticing silhouette, nothing
   shown). Safe content shows the real image.
7. **Clickable tags** — every tag chip, on every surface (character pages,
   gallery lightbox, Discover, profiles), links to a filtered browse view of
   that tag (characters + images, tabbed or mixed — designer's call). This is
   the navigation glue between surfaces, and delivers most of the value of
   search (out of scope) at a fraction of the cost. Needs: the filtered-view
   layout, tag-chip hover/tap state, and an empty state for sparse tags.
8. **Deletion & tombstones** — authors can delete any published content
   (chat, image, character, persona): the content is removed, but a permanent
   **attributed stub** remains — title/placeholder visual, the author's
   attribution chip (still linked; an anonymously-published chat's stub stays
   "Anonymous", decision 1), stats, and a "deleted by author" label.
   Forks, remixes, continuations, and lineage therefore never lose their
   trail back to the original author. One tombstone pattern designed once,
   themed per surface. Users agree to exactly this at publish time (B1);
   the delete confirm restates it ("removes the content; the attributed
   record remains").
   **Account deletion follows the same rule:** all of the user's published
   content tombstones at once, with attribution flattened to a neutral
   "deleted user" state (no profile link — the profile is gone). Chains stay
   structurally intact. This is part of the publish-time consequences copy
   too.

---

## Product decisions (resolved 2026-07-24 with the owner)

1. **Anonymity:** attributed by default, with a per-publish **anonymous
   toggle** (B1). Anonymous chats show "Anonymous" and never appear on the
   publisher's profile.
2. **Deletion:** authors can delete published content; an **attributed
   tombstone** remains so fork/remix chains never lose the original author
   (cross-cutting 8). Users explicitly agree to this at publish time.
3. **Personas:** published chats show the persona, and personas are **full
   public objects** (Epic I) with **compulsory versioning** — published
   versions are immutable, chats pin the version they used, copies dedup by
   provenance. A chat can't be published unless its persona is published.
4. **Fork version:** a fork pins the character version the chat was made
   with, never silently upgrades to latest (B3).
5. **Comments moderation:** report-only for v1 — instant post, report →
   admin removal (A5, cross-cutting 4).
6. **Highlights:** ranked by reactions; **Most viewed** exists as an
   additional sort/filter on public-chat shelves and highlights (A6/A7) —
   view counts are a tracked stat.
7. **Remix permission:** publishing = remixable, always; stated plainly in
   the character publish modal (Epic H).
8. **Names:** permanent **@handle** (chosen at registration with a
   choose-carefully warning; never renameable) plus a freely **changeable
   display name**; attribution always pairs both so display names can't
   impersonate (D1).
9. **Profile bio:** yes — one short line (~160 chars) + optional link,
   reportable like any UGC (D).
10. **Publish gate:** instant for all content types, report-only moderation;
    admin curation becomes the Featured layer, not an approval gate
    (cross-cutting 4).
11. **Comments scope:** everywhere — characters, published chats, and image
    lightboxes share one comments component (A5).
12. **Account deletion:** tombstone everything — published content is
    removed, stubs remain with attribution flattened to "deleted user";
    chains never break (cross-cutting 8).
13. **Moderation queue:** in scope for v1 (Epic J) — admins see reports
    (grouped per item) and can dismiss / remove content / ban, audit-logged.
    Automated triage, strikes, and appeals are v2.
14. **Removal cascade (J3):** character removal cascades to its images and
    featuring chats; persona removal is admin-chosen depth (scrub-only vs
    scrub + cascade, since a violating name contaminates transcripts);
    derived content (remixes, published forks) is auto-flagged for review,
    never blind-removed; removed items vanish from browse surfaces with
    placeholders only at direct URLs/chain rows, and the author is notified
    with the reason category.
15. **Image source:** published images are **generated in-app only** — no
    uploads in v1. Each image carries an explicit/safe flag stamped at
    generation time (C2).
16. **OG-card safety:** explicit content never appears in link previews —
    blurred-image cards (real image, heavy blur, logo/title overlay) for
    flagged content; real imagery for safe content (cross-cutting 6).
17. **Reaction privacy:** counts-only everywhere — no reactor lists; users
    see only their own reacted state (C1).
18. **Old character versions are chattable** — every version in the timeline
    can be chatted with; the hero CTA uses latest; stats aggregate at the
    character level (A3).
19. **Gallery curation:** a character's creator can hide any image from
    their character's page; the image survives in the global gallery and
    the publisher's profile (A4).
20. **Post-publish metadata:** titles/descriptions stay editable after
    publishing; only the published content (transcript, versions) is frozen
    (B1).

## Notes for engineering (not design decisions, don't lose them)

- **View counting** needs a definition (dedupe window, logged-out views,
  author self-views) before "Most viewed" ships — decision 6 assumes it.
  *(Resolved: architecture §4 — 24h viewer-hash dedupe, self-views excluded.)*
- **Every new public route** must be deliberately wired into the gate matrix
  (18+ consent gate, `PUBLIC_PATHS`, layout gates) — these are the first
  logged-out-reachable content pages beyond Discover.
- **Anti-abuse:** publish/comment/reaction/report rate limits; reactions and
  views are the ranking currency, so they're the farming target.
- **Existing catalog:** today's admin-curated `published_character` entries
  need a migration story — who is their attributed creator, and do they get
  pages/versions retroactively? *(Resolved: architecture §3.1 — seq-1
  versions backfilled, attribution from `source_user_id`, avatars
  grandfathered.)*
- **Build order:** Epic I (personas) gates chat publishing (B1); the
  at-generation explicit flag (C2) gates OG cards (cross-cutting 6); the
  report/tombstone plumbing (cross-cutting 4/8) gates everything public.
- **SEO/sitemap** for public pages is the organic half of the growth loop the
  OG cards start.

## Explicitly out of scope (v1)

Push/email notifications and notification settings (the in-app inbox in
Epic E is v1), following users, search across public content, editing a
published chat, comment threading beyond one level, badges/achievements,
leaderboards. Flag if any of these feels load-bearing for engagement.
