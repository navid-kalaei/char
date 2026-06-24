# Discord Funnel — Plan-Mode Prompts

Companion to [SOCIAL_GROWTH_DISCORD.md](./SOCIAL_GROWTH_DISCORD.md). Three
self-contained prompts, one per PR, in dependency order. Each is written for a
**fresh Claude Code session in plan mode** (shift+tab → plan mode, paste the
prompt). They're self-contained because a new session won't have prior chat
context — the spec document carries the decisions.

**Usage notes**

- **Run strictly in order** — each prompt assumes the previous PR is merged
  (Prompt 2 reuses `BrandIcons` and the env var from PR 1; Prompt 3 reuses
  everything plus the guild-id var).
- **Before PR 1 hits production**: the real never-expiring invite URL is
  needed. **Before PR 3's showcase works**: the server widget must be enabled
  and the guild id set. Both are Discord-side work (spec §3, rollout step 1),
  not code.
- After each plan is approved and implemented: `/qa` or `/design-review` to
  verify the UI, then `/ship` for the PR.

---

## Prompt 1 — PR 1: env + brand icons + navbar Discord icon + footer

```text
Read docs/growth/SOCIAL_GROWTH_DISCORD.md in full — it is the approved, already-reviewed
spec; do not re-litigate its decisions (§8 records them). Plan the implementation
of rollout steps 2 and 3 only (§6): the env config, the navbar Discord icon
(§2.1), and the app footer (§2.2). Do NOT include the modal, nudges, banner, or
community showcase — those are later PRs.

Scope to plan:
1. Add NEXT_PUBLIC_DISCORD_INVITE_URL (and the Discord guild id var for the
   future widget fetch) to .env.local.example with comments matching the file's
   existing style. Code must degrade gracefully when the env var is unset
   (hide the icon/links rather than render a dead link).
2. A small shared BrandIcons component (inline SVGs: Discord at minimum;
   X/Twitter, Reddit, GitHub as the footer needs them) — lucide-react 0.460 has
   no Discord glyph and its x/twitter icons are deprecated.
3. Icon-only Discord button in src/components/app-nav.tsx: desktop right side
   near the user menu, muted by default with blurple #5865F2 on hover; mobile as
   a "Community" row in the existing drawer (MobileNavLink supports icons).
   Note AppNav is also rendered on the public Discover page
   (src/app/(public)/page.tsx) — verify how it's used there and make sure the
   icon appears for logged-out visitors too.
4. New src/components/app-footer.tsx mounted in the root layout
   (src/app/layout.tsx) so it covers public + authenticated pages in one mount.
   Check chat pages: they use a dvh-based layout (see ChatMobileShell /
   mobile-responsiveness conventions) — plan how the footer interacts with the
   chat screen (it may need to be excluded or the chat layout already scrolls
   independently; investigate and decide).
5. Analytics per §7: social_link_clicked with platform + location ("nav" |
   "footer") via the track() helper in src/lib/analytics-client.ts.

Before writing the plan, read: src/components/app-nav.tsx, src/app/layout.tsx,
src/app/(public)/page.tsx, src/lib/analytics-client.ts, .env.local.example, and
one existing chat page layout.

Constraints: my next dev server may be running — never kill it and never run
`next build` (it clobbers the shared .next); verify with `npx tsc --noEmit` and
`npm run lint` instead. Match existing code style (Tailwind + shadcn-style,
cn() utility, comment density of neighboring files).
```

---

## Prompt 2 — PR 2: first-visit Discord modal

```text
Read docs/growth/SOCIAL_GROWTH_DISCORD.md in full — it is the approved spec; do not
re-litigate its decisions (§8). PR 1 (navbar icon, footer, BrandIcons component,
NEXT_PUBLIC_DISCORD_INVITE_URL env) is already merged — find and reuse those
pieces. Plan rollout step 4 only (§6): the first-visit Discord modal (§2.4).

Scope to plan:
1. New client component src/components/discord-invite-modal.tsx mirroring the
   structure and exact interaction model of src/components/ui/confirm-dialog.tsx
   (createPortal, backdrop fixed inset-0 z-50 bg-black/70 backdrop-blur-sm,
   panel rounded-xl border bg-card p-6 shadow-2xl, animate-in fade-in /
   zoom-in-95, Escape + backdrop dismiss, body overflow lock). Discord icon from
   the existing BrandIcons set; blurple #5865F2 accent on the primary button
   only. Headline + 2–3 bullet value props (early access, help, character
   drops) + "Join Discord" (primary, new tab) + "Maybe later" (ghost).
2. Show once per user: localStorage flag char:discord-modal:v1, checked
   client-side after mount so it never blocks first render. Signed-in users
   only: mount it in src/app/(app)/layout.tsx (the authenticated shell).
   Never render if NEXT_PUBLIC_DISCORD_INVITE_URL is unset.
3. Analytics per §7: discord_modal_shown (trigger: "first_visit"),
   discord_modal_joined (source: "modal"), discord_modal_dismissed
   (method: "button" | "backdrop" | "escape") via track() from
   src/lib/analytics-client.ts.
4. Known caveat to honor (§2.4): every existing user sees it once on deploy —
   that's intended; just make sure dismissal in any form permanently sets the
   flag.

Before writing the plan, read: src/components/ui/confirm-dialog.tsx,
src/app/(app)/layout.tsx, src/lib/analytics-client.ts, and the BrandIcons +
footer components from PR 1.

Constraints: my next dev server may be running — never kill it and never run
`next build`; verify with `npx tsc --noEmit` and `npm run lint`. The (app)
layout is a server component — keep the modal a client island; don't convert
the layout.
```

---

## Prompt 3 — PR 3: contextual nudges + community showcase

```text
Read docs/growth/SOCIAL_GROWTH_DISCORD.md in full — it is the approved spec; do not
re-litigate its decisions (§8). PRs 1–2 are merged (BrandIcons, nav icon,
footer, invite-URL env, first-visit modal) — reuse their pieces. Plan rollout
steps 5 and 6 (§6): contextual post-value nudges (§2.5) and the anonymous
community showcase (§2.3). This is the widest-touch PR — if your investigation
suggests it should be split into two PRs (nudges / showcase), say so in the plan.

Nudges scope (signed-in, inline cards/toasts, never modals, max one per screen):
1. After a successful character import → "Find more cards and share yours in
   our Discord." Find the import success UI path first.
2. After publishing to Discover → "Announce it in Discord." Find the admin/user
   publish flow's success state.
3. Error/limit walls → "Get help in Discord" (find where upstream/model errors
   surface to the user; do not touch the error-sanitization pipeline itself).
4. Empty states (no characters / no chats) → "Stuck for ideas? Grab character
   drops in our Discord."
5. A permanent "Community" row on the Settings page.
6. Analytics per §7: discord_nudge_shown / discord_nudge_joined with context:
   "import" | "publish" | "error" | "empty_state".

Showcase scope (anonymous-facing, passive, must never compete with signup CTA):
7. Server-side fetch of Discord's widget API
   (https://discord.com/api/guilds/<id>/widget.json) using the guild-id env var
   from PR 1, cached ~5 minutes (Next fetch revalidate). Render nothing on
   fetch failure or when online count is below a floor (~20) — never a spinner,
   never block render.
8. Discover page (src/app/(public)/page.tsx): a quiet strip — live online count
   + "Characters shared by the char community — new drops land in Discord
   first."
9. /start/[id] pages: one line "shared from the char community" with the
   Discord link.
10. Analytics per §7: discord_showcase_shown (placement: "discover" | "start",
    online_count) / discord_showcase_joined.

Before writing the plan, investigate where each moment lives: the import flow's
success state, the publish-to-Discover flow, the user-facing error surfaces in
the chat UI, the empty states on the characters/chats pages, the Settings page,
src/app/(public)/page.tsx, and src/app/start/[id]/.

Constraints: my next dev server may be running — never kill it and never run
`next build`; verify with `npx tsc --noEmit` and `npm run lint`. Keep nudges as
small client islands; don't restructure the flows they attach to.
```
