# Handoff: Hi-Fi Design Pack (all surfaces)

## What this is
Nine hi-fi design documents for Char, rendered in the app's shipped dark theme with real placeholder character art. Each doc is a standalone HTML file — open it in a browser (it needs the sibling support.js and assets/ folder, so keep this directory together). They are VISUAL REFERENCES, not production code.

**Important framing:** the flows and functionality in these docs match the existing wireframe docs 1:1 (same sections, same frame ids like 1a / 4c / §03). Only the visual treatment changed: real theme tokens, real art, color semantics. If a behavior in a mock conflicts with the wireframe doc's annotations, the annotation text (monospace captions under each frame) wins.

## Files
- Nav Hi-Fi.dc.html — desktop sidebar (224px, collapsible to 64px rail), mobile bottom tabs + More sheet, chat page (icon rail · portrait panel · chat column), message treatment, memory drawer (shipped + revised), edit character, Discover footer, character gallery + lightbox. Includes an IMPLEMENTATION SPEC block with behavioral contracts — read it.
- Chat Publishing Hi-Fi.dc.html — publish flow (irreversibility modal, anonymous, persona gate), read-only story page, fork flow, owner states (badges, manage, tombstone confirm).
- Persona Publishing Hi-Fi.dc.html — persona publish modal, /p/[persona] page, "Use this persona" stateful CTA, update offers (v2→v3, edited 3-way), tombstone + empty states.
- Community Hi-Fi.dc.html — shared primitives: attribution chip, reaction bar (closed 7-emoji set), irreversibility modal template, tombstone + report, comments.
- Character Page Hi-Fi.dc.html — the anchor surface /characters/[id]: hero, about, gallery, public chats, highlights, versions, lineage & remixes, comments; states; lightbox; image publish modal; remix distinctness gate; remix badge + "+N variants" stacking.
- Profile and Handle Hi-Fi.dc.html — registration handle step (all inline states), /u/[handle] visitor + own modes, profile tabs, share sheet component.
- Retention Surfaces Hi-Fi.dc.html — "Stills" gallery, private ☆ favorites vs public ♥, notifications inbox, tag browse, OG link-preview cards (safe + blurred 18+ variants).
- Image Generation Studio Hi-Fi.dc.html — studio screen, wand prompt states, money states (insufficient / failed = not charged / refused), private library, inline avatar modal.
- Moderation Queue Hi-Fi.dc.html — /admin moderation: queue, detail, blast-radius confirms, audit log. Desktop-only internal tool.

assets/ — placeholder character art (PNG). Real data supplies actual avatars; never ship these.
**Not committed** (`.gitignore`): 40 MB of placeholder art would sit in git history forever. The
folder is kept locally beside these docs — every frame renders empty tiles without it, so copy it
in from the original handoff before opening a doc in a browser.
support.js, image-slot.js — runtime for opening the docs in a browser; ignore for implementation.

## Design tokens (globals.css .dark — use Tailwind classes bound to these vars, never hard-coded hex)
- --background: 222 24% 7% · sidebar/chrome: 222 24% 6% (--sidebar)
- --card: 222 22% 10% · --secondary/--muted: 222 18% 14% · --accent/--border: 222 18% 18%
- --primary: 217 91% 60% · --foreground: 220 14% 92% · --muted-foreground: 220 9% 64%
- dialogue amber (--chat-quote): 34 92% 62% · online green (--online): 142 60% 50% · discord: 227 58% 65%
- After Dark 18+ gradient: --ad-from 350 85% 62% → --ad-to 300 80% 62%
- radius: --radius .75rem scale (items 8px, cards ~10-12px)

## Color semantics used consistently across all docs
- BLUE (primary) — the one primary action per surface, links/@handles, selection, your-own-reaction, unread, "Published" badges.
- AMBER — irreversibility (! modal headers), open/unresolved, permanence warnings, insufficient balance, safety refusals, parent-removed flags.
- RED — destructive actions + confirms, severe report reasons, moderation history, failures. Red appears ONLY at the destructive/severe moment.
- GREEN — success/valid/available, "you were not charged", prices & wallet.
- VIOLET — everything remix (badge, button, "remixed from") and the AI wand (✨ Improve / generate).
- GOLD square outline ☆ — private favorite (vs round blue ♥ public reaction; never adjacent).

## Conventions
- Frame ids match the wireframe docs (e.g. section 01-07, options 1a/2b). Monospace captions under frames carry behavior notes — treat them as requirements.
- Mobile targets ≥44px; publish CTAs stay disabled (muted) until the agree checkbox is on; destructive CTAs stay muted-red until agreed.
- Tombstone primitive: dashed border + ⌀, label swaps (deleted by author / removed by moderation / deleted user / hidden by creator).
