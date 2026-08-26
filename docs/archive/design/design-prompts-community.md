# Design prompts — Community layer

Companion to `DESIGN-BRIEF-COMMUNITY.md`. Eight prompts, one per design
phase, in dependency order (Prompt 8 was added 2026-07-25 for the slice-2
generator and runs early — before the personas phase needs its inline modal). Each prompt is self-contained — it carries the
context it needs, so it works even if the agent can't see the full brief.

How to use:
- **This is the wireframe pass.** Every prompt asks for grayscale
  wireframes — structure, hierarchy, flows, and states — not visual design.
  For the later high-fidelity pass, reuse these same prompts with the
  deliverable line swapped and the approved wireframes attached.
- **All eight prompts are DONE** — outputs live in Claude Design project
  `c180029b-17a7-4723-8a29-1c993d599cef` (file map + how to retrieve them:
  `docs/archive/community/plan.md` §Wireframes; Prompt 1's sheet is the file
  named "Community Wireframes"). Prompt 8's output ("Image Generation Studio
  Wireframes") landed 2026-07-26 — agent-authored v0, pending owner review.
- **2026-07-26 cross-validation deltas** are folded into the prompt text
  below, but the Prompt 1–7 wireframes predate them — pick these up in the
  hi-fi pass: the character page carries a reaction bar + a page-level
  report affordance and its lightbox a report affordance (Prompt 5); the
  read-only chat page gets a page-level report affordance (Prompt 4);
  Prompt 8's profile-avatar flow is pick-from-existing only.
- Send **one prompt per session**, in order.
- After each phase, save the output. When a later prompt says *"reuse the
  components from the attached sheet"*, attach the Phase 1 output (or the
  relevant earlier phase). If you can't attach, the prompts still describe
  the components well enough to proceed.
- If the agent asks a product question, the answer is almost certainly in
  `DESIGN-BRIEF-COMMUNITY.md` → "Product decisions" (20 resolved items).
  Don't let it reopen decided questions.

---

## Prompt 1 — Foundation components

> You are designing the shared component library for the community layer of
> **Char**, an 18+ anime AI-character-chat platform (dark, immersive
> aesthetic; mobile-first responsive web app). These components will be
> reused across every public page designed later, so design them once, as a
> component sheet, with desktop and mobile variants and all listed states.
>
> Design these five component families:
>
> 1. **Attribution chip** — avatar + display name + @handle (always both:
>    display names are changeable, handles are permanent identity). Links to
>    the user's profile. Variants: full (avatar + both names), compact (grid
>    cards), "Anonymous" (no avatar, no link), "deleted user" (flattened,
>    no link).
> 2. **Reaction bar** — a closed set: like/heart plus 5–7 anime-flavored
>    emoji you choose (no full emoji picker; the engineering set is pinned
>    as ❤️ 🔥 😂 😭 😳 👀 — use it in the hi-fi pass). Compact bar with per-emoji
>    counts, tap-to-react, a small picker popover, and a "you reacted"
>    state. Counts only — never show who reacted.
> 3. **Irreversibility modal** — the publish-confirmation pattern. Shows:
>    what becomes visible (content preview), the consequences list
>    (permanent — can never be made private; deleting later leaves a
>    permanent attributed record), and an explicit agree affordance
>    (checkbox or typed confirm — not a reflex click). Design it as a
>    template: title, preview slot, consequences slot, options slot.
> 4. **Placeholder/tombstone states** — one visual pattern, four labels:
>    "deleted by author" (keeps attribution chip), "removed by moderation",
>    "deleted user", "hidden by creator". Used at direct URLs and in
>    list rows (forks/lineage) — design both a full-page and a row variant.
>    Also design the **report action**: a small affordance available on any
>    public content, opening a modal with a closed reason list (underage
>    content, non-consensual content, harassment/hate, spam/scam, other +
>    short text), one tap + confirm, quiet confirmation after.
> 5. **Comments component** — composer, flat list (one level of threading
>    max), sort toggle (top/new), report action per comment, moderated/
>    deleted placeholder, empty state. No reactions on comments.
>
> Deliverable: one **wireframe** component sheet (desktop + mobile) —
> grayscale, boxes and labels, no colors or typography styling — each
> component with its states labeled. Keep the structural language cohesive
> and reusable — these are primitives, not page designs.

---

## Prompt 2 — Identity: registration names + public profile

> You are designing user identity for **Char**, an 18+ anime
> AI-character-chat platform (dark, immersive aesthetic; mobile-first
> responsive web app). Reuse the components from the attached sheet
> (attribution chip, report action, placeholder states) where they appear.
>
> Name model: every user has a **permanent @handle** (drives their profile
> URL and attribution; can never be changed) and a **changeable display
> name** (spaces/emoji allowed, defaults to the handle). Attribution always
> shows both.
>
> Design:
>
> 1. **Registration handle step** — choose a handle with inline
>    availability check (taken/invalid states, suggestion when taken) and a
>    clear "choose carefully — this can never be changed" warning placed so
>    it's read *before* confirming. Optional, skippable display-name field.
>    Also design the same step as a **one-time prompt** shown to existing
>    users on their next visit (same component, second context).
> 2. **Public profile page** (`/u/handle`) — shows only published content.
>    Header: avatar, display name + @handle, join date, headline counts,
>    and a short bio (one ~160-char line + one optional link, reportable).
>    Four tabs: Characters, Chats, Images, Personas — each with an empty
>    state that looks intentional, not broken.
> 3. **Two modes** — visitor view, and own-profile view (adds edit
>    affordances for avatar, display name, bio only; published content is
>    managed at its source). The public avatar is picked from the user's
>    platform-generated images — no upload; without one, a neutral/
>    initials chip renders (design both states).
>
> Deliverable: **wireframes** (desktop + mobile) — grayscale, boxes and
> labels: layout, hierarchy, flows, and every listed state. No colors, no
> typography styling, no imagery beyond placeholders. Scope: the registration
> step (both contexts), and the profile in both modes including at least one
> empty tab and one populated tab.

---

## Prompt 3 — Public personas

> You are designing public personas for **Char**, an 18+ anime
> AI-character-chat platform (dark, immersive aesthetic; mobile-first
> responsive web app). A persona is the user's own roleplay identity (name,
> avatar, description) shown in chats. Personas can be published — this is a
> prerequisite for publishing chats, designed before the chat flows. Reuse
> the attached foundation components (irreversibility modal, reaction bar,
> attribution chip, tombstones, comments are NOT on personas).
>
> Rules that shape the design: publishing is permanent (delete leaves an
> attributed tombstone); published personas are **versioned** — every
> publish creates an immutable version, later edits create new versions.
>
> Design:
>
> 1. **Persona publish flow** — the irreversibility modal instantiated for
>    personas: preview of what becomes visible (name, avatar, description),
>    consequences, explicit agree. Public avatars must be platform-generated:
>    if the persona's avatar isn't, the flow offers generate-one-inline
>    (compact generation modal) or publish avatar-less (neutral chip) —
>    never a dead-end error.
> 2. **Persona page** — deliberately lighter than a character page: avatar,
>    name, description, creator attribution chip, reaction bar, a version
>    history timeline, and a shelf of published chats featuring this
>    persona. Primary CTA: **Use this persona**.
> 3. **"Use this persona" states** — the CTA is stateful: never copied →
>    "Use this persona" (copies it into the viewer's own personas); already
>    copied → "In your personas → open". It must never silently create a
>    duplicate.
> 4. **Update offer** — when the source publishes a newer version, the
>    user's copy shows an "Update available (v3)" affordance: unedited copy
>    updates in one tap; edited copy asks — apply as new version / keep
>    mine / save as separate copy.
> 5. **States** — tombstoned persona page, empty published-chats shelf.
>
> Deliverable: **wireframes** (desktop + mobile) — grayscale, boxes and
> labels: layout, hierarchy, flows, and every listed state. No colors, no
> typography styling, no imagery beyond placeholders. Scope: the publish
> modal, the persona page (normal + tombstoned), and the Use/Update states.

---

## Prompt 4 — Chat publishing, the read-only chat page, and forking

> You are designing chat publishing for **Char**, an 18+ anime
> AI-character-chat platform (dark, immersive aesthetic; mobile-first
> responsive web app). Users publish their private chats as public read-only
> stories; others read, react, and fork them. Reuse the attached foundation
> components (irreversibility modal, reaction bar, attribution chip,
> comments, tombstones) and the persona page/chip from the personas phase.
>
> Rules that shape the design: publishing is permanent (delete leaves an
> attributed tombstone); a chat can only be published if its character is
> public and its persona is published; publishing is attributed by default
> with an anonymous option; title/description stay editable after publish,
> the transcript is frozen.
>
> Design:
>
> 1. **Publish flow** (entry: chat header ⋯ menu) — the irreversibility
>    modal instantiated for chats: consequences + explicit agree, exactly
>    what becomes visible (full transcript including the user's messages,
>    and the persona — shown as a chip), an **anonymous toggle**, title +
>    optional description. If the persona isn't published yet, the flow
>    includes publishing it as an inline step — never a dead-end error.
>    Note: on an anonymous publish the persona appears as an unlinked
>    snapshot (a linked persona would deanonymize).
> 2. **Read-only published chat page** — visually distinct from the live
>    chat room so read-only is unmistakable (no composer, reading-focused).
>    Header: character link, publisher attribution (or "Anonymous"), persona
>    chip, stats (views, reactions, forks), and a quiet page-level report
>    affordance. Per-message reaction bars. Each
>    message carries quiet **Branch from here** and **report** affordances
>    on hover/tap.
>    Primary CTA: **Fork & continue**. Below the transcript: a
>    **Continuations** section (published forks of this chat — forker, where
>    they branched, length; empty state nudges "be the first") and the
>    comments component.
> 3. **Fork flow** — one flow for both cases (fork from the end = branch
>    point is the last message): a brief confirm step ("you'll continue this
>    story privately as yourself — persona and model are yours"; show the
>    branch point when mid-chat), then straight into the user's live chat.
>    The forked chat shows a "forked from …" provenance link.
> 4. **Owner-side states** — "Published" badge + public-page link on the
>    chat in the user's own list; a Delete control leading to the tombstone
>    confirm ("removes the content; the attributed record remains");
>    editable title/description after publish.
>
> Deliverable: **wireframes** (desktop + mobile) — grayscale, boxes and
> labels: layout, hierarchy, flows, and every listed state. No colors, no
> typography styling, no imagery beyond placeholders. Scope: the publish
> modal (attributed + anonymous + persona-gate variants), the read-only
> page, the fork confirm, and the owner-side states.

---

## Prompt 5 — The character page, image publishing, and remix

> You are designing the character page — the anchor surface of **Char**, an
> 18+ anime AI-character-chat platform (dark, immersive aesthetic;
> mobile-first responsive web app). Every public character gets a page
> composing: identity, gallery, comments, published chats, highlights,
> versions, and remix lineage. Goal: a visitor wants to start a chat within
> 10 seconds. Reuse the attached foundation components and the published-
> chat card/shelf patterns from the chat phase.
>
> Rules that shape the design: images are generated in-app only; every
> character version is chattable but the hero CTA always starts the latest;
> any public character can be remixed; remixes must be distinguishable at a
> glance; the page is reachable logged-out (interactions prompt sign-in).
>
> Design the page sections (order/layout is yours):
>
> 1. **Hero** — portrait, name, tagline, creator attribution chip, tags
>    (clickable), headline stats (chats, reactions, remixes), the
>    character's reaction bar (characters are reactable — same closed emoji
>    set), and a quiet report affordance. Primary CTA
>    **Start chat**, always visible; secondary **Remix**.
> 2. **About** — curated/truncated presentation with expand (raw cards are
>    long and prompt-like — no wall of text).
> 3. **Version history** — timeline: what changed, when, by whom; each
>    version viewable and chattable ("Chat with this version"); current
>    version marked.
> 4. **Image gallery** — grid + lightbox; reaction bar, comments, and a
>    report affordance inside the lightbox; publish-image entry point. The character's creator can
>    **hide** an image from this page (it survives elsewhere) — design the
>    hidden state in the creator's management view.
> 5. **Comments** — the shared comments component.
> 6. **Public chats shelf** — published chats featuring this character:
>    title, author, length, reactions, views. Sort chips: Top / Most
>    viewed / New.
> 7. **Message highlights** — most-reacted messages as quotable cards (with
>    a Most-viewed filter); each card: read in context + **Branch from
>    here**.
> 8. **Lineage & remixes** — if this character is a remix: "remix of
>    *Parent* (v3) ← original *Origin*" (deep chains collapse the middle).
>    If it has remixes: a Remixes shelf ("remixed 14×") + family stats
>    ("12k chats across the family").
>
> Also design:
>
> - **Image publish flow** — the irreversibility modal instantiated for a
>   generated image (shorter copy, same pattern).
> - **Remix publish distinctness gate** — a remix can't publish with the
>   original's name AND avatar. Show a side-by-side "yours vs original"
>   card; on a duplication hit, resolve inline in the same modal: name edit
>   with one-tap suggestion, and an avatar picker offering generate-new
>   (with in-modal progress) or pick-from-your-images. Speed is the
>   constraint — one extra screen and a few taps, never a detour.
> - **Remix badge** — compact "↗ remix of *Original* by *Creator*" for
>   cards and the page hero; corner-glyph variant for dense grids; and a
>   "+3 variants" stacking affordance for grids where an original and its
>   remixes would appear together.
> - **States** — logged-out visitor, empty gallery/chats/comments,
>   single-version character.
>
> Deliverable: **wireframes** (desktop + mobile) — grayscale, boxes and
> labels: layout, hierarchy, flows, and every listed state. No colors, no
> typography styling, no imagery beyond placeholders. Scope: the full page
> (populated + sparse), the image publish modal, the remix distinctness
> modal (clean + duplication-hit), and the badge/stacking variants.

---

## Prompt 6 — Browsing & engagement loops: gallery, favorites, inbox, tags, share cards

> You are designing the browsing and retention surfaces for **Char**, an
> 18+ anime AI-character-chat platform (dark, immersive aesthetic;
> mobile-first responsive web app). These five pieces multiply engagement
> around the content pages that already exist (character pages, published
> chats, image lightbox). Reuse the attached foundation components.
>
> Design:
>
> 1. **Global image gallery** — a dedicated page (own main-sidebar entry;
>    propose a name more evocative than "Images"): masonry grid, infinite
>    scroll, sort chips Top / New. Lightbox adds: character attribution
>    chip + **Start chat** CTA (every image funnels into a chat), publisher
>    attribution, reactions, comments.
> 2. **Favorites** — a private star toggle on characters, published chats,
>    and images: no counts, never public, no notification to the creator.
>    Must be visually distinct and physically separated from the public
>    reaction heart so users never confuse the two. Plus a Favorites page
>    (tab per content type, sorted by recently saved; empty state teaches
>    the star).
> 3. **Notifications inbox** — a bell with unread badge in the app chrome,
>    opening a plain reverse-chronological list. Aggregated entries ("3
>    people reacted to …"), read/unread, empty state. Event types: reacted
>    (image/message/character/persona), commented, forked your chat,
>    published a fork, remixed your character, moderation removal (with
>    reason), published a remix of your character, a character you use
>    published a new version (with an "update available" affordance on the
>    entry). No settings screen.
> 4. **Tag browse view** — every tag chip anywhere links here: a filtered
>    view of that tag's characters + images (tabbed or mixed — your call),
>    with an empty state for sparse tags.
> 5. **Share/OG cards** — one link-preview template per surface (character,
>    chat, image, persona, profile): portrait/image, title, attribution, one
>    headline stat. Content flagged explicit uses the **blurred variant**:
>    the real image under a heavy blur with logo/title overlay — enticing
>    silhouette, nothing shown.
> 6. **Share action** — a Share button on all five public surfaces
>    (character page header, published-chat header, image lightbox,
>    persona page header, profile header) opening a share sheet: Copy link (with a "link
>    copied" confirmation), X/Twitter, Reddit, and the native share
>    sheet on touch devices (the route to Discord etc.). Desktop:
>    popover anchored to the button; mobile: bottom sheet. Sharing is
>    always allowed — explicit content is protected by the blurred OG
>    card, not by hiding the button.
>
> Deliverable: **wireframes** (desktop + mobile) — grayscale, boxes and
> labels: layout, hierarchy, flows, and every listed state. No colors, no
> typography styling, no imagery beyond placeholders. Scope: the gallery,
> Favorites page, inbox (populated + empty), tag view, the OG card set
> (all five surfaces, safe + blurred variants), and the share sheet
> (desktop popover + mobile bottom sheet, incl. the copied state).

---

## Prompt 7 — Admin moderation queue

> You are designing the admin moderation surface for **Char**, an 18+
> anime AI-character-chat platform (desktop-first is acceptable here —
> internal tool, lives in the existing /admin area). All publishing is
> instant with report-driven moderation, so this queue IS the safety
> system; optimize for an admin clearing reports fast and confidently.
> Reuse the attached placeholder/tombstone states where content appears.
>
> Design:
>
> 1. **Queue** — one row per reported *item* (not per report): content
>    preview, type, report count, top reason, age of oldest unresolved
>    report. Sort: most-reported / oldest-waiting. Filters: type, reason,
>    status (open/resolved). States: empty queue; reports on content the
>    author already deleted (auto-resolved with a note).
> 2. **Detail view** — the content rendered as users see it, all report
>    reasons/notes, the author with moderation history (prior removals),
>    link to the live page.
> 3. **Actions** — *dismiss*, *remove content*, *ban user* — each with a
>    confirm that states its blast radius, because removal cascades:
>    - Image → just the image.
>    - Chat → the chat + its highlights; published forks get auto-flagged
>      into this queue ("parent removed"), not auto-removed.
>    - Character → full cascade: its images and featuring chats removed
>      together; remixes auto-flagged.
>    - Persona → the dialog asks the admin to pick depth: **Scrub only**
>      (chip in chats flattens to neutral "User"; chats stand — for
>      avatar/description violations) or **Scrub + cascade** (featuring
>      chats removed — for name violations, since the name pervades
>      transcripts).
>    The cascade confirm lists everything it will remove/flag. Every action
>    is audit-logged (who, what, when, which reports resolved) — show the
>    log entry pattern.
> 4. **"Parent removed" flagged rows** — auto-flagged forks/remixes appear
>    in the queue marked with their origin, for individual decisions.
>
> Deliverable: **wireframes** (desktop is enough — internal tool) —
> grayscale, layout, hierarchy, and states only. Scope: the queue
> (populated + empty), a detail view, all three action confirms including
> both persona depths and a character-cascade confirm showing its
> blast-radius list.

---

## Prompt 8 — Image generation studio (added 2026-07-25; slice-2 design gap)

> You are designing the **image generation studio** for **Char**, an 18+
> anime AI-character-chat platform (dark, immersive aesthetic; mobile-first
> responsive web app). Users generate images OF a specific character —
> generation is always rooted in a subject (a character, or for avatar
> generation, the user's persona), never a blank canvas. Generation is
> **paid** (prepaid wallet, per-image price varies by model); generated
> images are private until the user publishes them elsewhere (that publish
> flow exists — don't redesign it).
>
> Design:
>
> 1. **The studio screen** — reached from a character (character page,
>    editor, or library). Character context is always visible (portrait +
>    name). Sections:
>    - **Model picker** — a short curated list. Each model shows ONLY a
>      display name + a one-line hint tag ("best for anime",
>      "photorealistic", "soft illustration" — placeholder copy, engineering
>      supplies real names) + per-image price. No provider names, no
>      technical parameters. Single-select, remembers last choice.
>    - **Prompt field** — pre-filled automatically from the character (the
>      system derives a prompt from the character's appearance/personality).
>      The user can: **accept** it as-is, **regenerate** the suggestion, or
>      **edit it freely** as text. Design this as the existing "wand"
>      pattern: suggestion + regenerate + editable field. The prompt is
>      plain text — no tag-builder UI.
>    - **Generate action** — shows the price; disabled with an inline
>      top-up nudge when the wallet balance is insufficient.
> 2. **Progress + result** — in-place progress (generation takes ~10–30s),
>    then the result large, with actions: **save** (to the character's
>    private images), **set as avatar**, **publish** (opens the existing
>    publish flow; shown only when the character is public), **generate
>    another** (keeps prompt), **discard**. Assume single-image results.
> 3. **The character's private image strip/library** — where saved
>    generations live on the character (grid, newest first; each opens a
>    viewer with the prompt it was made from and a "reuse this prompt"
>    action). Empty state teaches the studio.
> 4. **States** — insufficient balance; generation failed (user is NOT
>    charged — say so); generation refused by the safety check (calm,
>    non-accusatory copy, prompt kept so the user can edit); an
>    explicit-flagged result (small badge; informational, not a warning).
> 5. **The inline avatar-generation modal** — the compact variant of this
>    studio used mid-flow (publishing an imported character requires
>    generating an avatar first; the remix and persona-avatar flows use the
>    same modal, prompt-rooted in the persona for persona avatars; the
>    profile-avatar flow uses only its pick-from-existing path — profile
>    avatars are picked from existing generated images, never generated
>    fresh): model
>    picker collapsed to a default, prompt pre-filled, generate-with-progress
>    in-modal, or "pick from existing images of this character". One tap to
>    apply and return to the interrupted flow. Design it as the same
>    components at modal scale, not a separate design.
>
> Deliverable: one **wireframe** set (desktop + mobile) — grayscale, boxes
> and labels, no colors or typography styling — the studio, the result
> states, the library strip, and the inline modal, each with the listed
> states labeled.
