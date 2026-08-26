# SillyTavern chat import / export — implementation prompt

> Hand this file to the `/feature` skill. It is the brief, not the plan — the agent
> still plans first and gets sign-off before writing code. Closes the "Chat
> import/export" gap in [`st-feature-gaps.md`](../../roadmap/sillytavern-parity/st-feature-gaps.md).
>
> Decisions already made (don't re-litigate): loose `.jsonl` only (no folder/zip),
> memory pointers land at the end of imported history with an opt-in rebuild,
> ST-compatible user-facing export ships in the same pass with admin/billing fields
> stripped, group chats are skipped rather than flattened.

---

Implement **SillyTavern chat import + ST-compatible chat export** for Char.

Plan first (plan mode), get my sign-off, then build. Follow `docs/feature-playbook.md` and the CLAUDE.md definition of done. This is a security-sensitive feature that ingests untrusted third-party files and emits user data — treat it that way throughout.

## Goal

A user who has been using SillyTavern can bring their chat history into Char, and can take it back out again in a format SillyTavern can re-import. No lock-in, no data mangling, no security holes.

## Scope (v1 — do not widen without asking)

**In:**
1. **Import**: a user drops one or more loose `.jsonl` SillyTavern chat exports on a new import surface. A review screen shows what will be imported and which Char character each chat will attach to. Nothing is written until they confirm.
2. **Export**: a user-facing "Download chat" that emits a **SillyTavern-compatible `.jsonl`** that ST can actually re-import.
3. A "Build memory from this history" opt-in action on an imported chat.

**Out (explicitly):** folder/zip/directory upload, `.png`/card import in this flow (the existing `/import` page already does cards — link to it), group chats, plain-text ST exports (lossy, not re-importable), ST `extra.*` payloads (images, reasoning, attachments).

## Background you must read before designing

- `src/db/schema/chat.ts` — `chat` (pins `character_id` = immutable **cardId**, `lineage_id` = character identity, `version` CAS, memory pointers), `chat_message` (dense `seq`, `role: "user"|"character"`, `hidden`, `swipe_id`), `message_swipe`, `chat_active`.
- `src/lib/chats.ts` — `ChatMessage`/`ChatSession` types, the **swipe invariant** (`content === swipes[swipe_id]`), `withChatTx`/`mutateChat`, `newChatShell`, `seedOpener`, `appendMessage`, `listAllChatsForExport`.
- `src/lib/chat-export.ts` + `src/app/api/admin/chats/export/route.ts` — the existing **admin-only** export (char-native JSON, includes usage/billing rollups).
- `scripts/promptgen.mjs` → `resolveStJsonl` (~line 255) — the existing, working ST JSONL reader. It is your reference mapping. Do not reinvent it; lift and harden it into `src/lib/`.
- `src/lib/import.ts` + `src/lib/card-sanitizer.ts` — how character card import is done (conventions for untrusted-file handling, moderation, lineage creation).
- `src/lib/billing/chat-rate-limit.ts` — the **existing rate limiter**. Reuse/extend it; do not write a second one.
- `src/components/message-content.tsx` — messages render through react-markdown + `rehype-sanitize`.
- `src/lib/entity-extraction.ts`, `src/lib/chat-memory.ts` — the memory pipeline and its pointers.
- `docs/architecture/auth.md` §12–13, `docs/architecture/zod-validation.md`, `docs/archive/code-quality/code-fragility-audit.md`.
- `docs/roadmap/sillytavern-parity/st-feature-gaps.md:13` — this feature is the listed gap; tick it when done.

## The ST format (source of truth: the container, see Testing)

A ST chat export is JSONL. Line 1 is a metadata header (identified by the presence of `chat_metadata`; some exports omit it entirely — handle both). Every later non-blank line is one message.

Mapping contract (ST → Char):

| ST | Char | Notes |
|---|---|---|
| `is_user` | `role: "user" \| "character"` | |
| `is_system` | `hidden` | keeps it out of the prompt, same semantics as ST |
| `mes` | `content` | already holds the active swipe |
| `swipes[]` + `swipe_id` | `swipes` + `swipe_id` | **repair the invariant** if the file disagrees (`content === swipes[swipe_id]`); if `swipe_id` is out of range, clamp and prefer `mes` |
| `send_date` | `at` | tolerant parse — ST has written both epoch-ms **and** strings like `"May 5, 2024 1:23pm"`. Never produce `NaN`; fall back to synthesized monotonic timestamps so ordering always survives |
| `chat_metadata.note_prompt` | `authors_note` | |
| source filename | `title` | sanitize hard (see security) |
| `extra.*` | dropped | tell the user on the review screen; don't silently lose it |

The chat's line-1 message is the greeting — **do not seed an opener**. `startNewChat`/`seedOpener` must not run on the import path; build the shell with the imported messages as `seq` 0..n-1.

## Character resolution (the crux — a lone .jsonl carries no card)

A chat row cannot exist without a `lineage_id` + a pinned `cardId` the user owns. So:

1. Auto-match the header's `character_name` (fall back to the message `name` of the first non-user line) against the user's own lineages by current-snapshot name, case-insensitively, trimmed.
2. Exactly one match → preselect it in the review table, user can override.
3. Zero or multiple matches → the row is **unresolved**; the user picks from a combobox of *their own* characters. Unresolved rows cannot be imported.
4. If they have no suitable character, the review screen links to the existing `/import` page to bring the card in first, and explains why.
5. **The chosen lineage is re-verified server-side against the session user on commit.** Never trust a client-supplied lineage id — resolve ownership through the existing helpers (`getCharacter` / lineage ownership checks), and pin `chat.character_id` to that lineage's `currentCardId`.

Group chats (multiple distinct non-user speakers, `is_group`, or ST group markers) → show as **skipped, with the reason stated**, never flattened.

## Memory pointers (decided)

On import, set the memory pointers **to the end** of the imported history (`extractedThrough`/`summarisedThrough`/`vectorIndexedThrough` = message count) so the user's first reply does not silently drag 600 messages through the metered summariser/extractor and bill them.

Then add an opt-in **"Build memory from this history"** action (chat drawer) that resets the pointers to 0 and lets the existing lazy pipeline backfill. It must show a cost estimate and an explicit confirm before spending. Verify against the actual chunking/budget code that this is the right lever.

## Export (decided)

- New **user-facing** export of a chat the session user owns, emitted as **SillyTavern-compatible JSONL** — a real ST header line + one message per line, round-trippable back into ST. Verify by actually re-importing the output into the ST container.
- **Strip every admin/business field.** The user export must NOT contain usage rollups, per-message `generations`, model names, costs, `exportedBy`, or other users' anything. The admin export (`src/lib/chat-export.ts`) keeps those — do not just reuse its serializer; the two audiences are different.
- Authorization is the point: a user can export **only their own** chats. Scope by `userId` in the data layer (not just in the handler), and write an explicit cross-user IDOR test.

## Security — the bar for this feature (untrusted input + data egress)

Assume every uploaded byte is hostile. Work through OWASP Top 10 explicitly in the plan and say how each is handled or why it doesn't apply.

**Ingest (import):**
- `withUser` on the route; identity from the session only, never from the body. `npm run test:route-guard` must pass.
- Hard caps, all named constants, all enforced **server-side** (client-side checks are UX only): max file size, max files per request, max total bytes, max lines, max bytes per line, max messages per chat, max swipes per message, max content length per message. Reject with a clear 4xx + a user-readable reason; never OOM.
- Stream/bound the read — do not slurp an arbitrarily large body into memory. Cap before parse.
- Extension + MIME + content sniffing. A file claiming `.jsonl` that isn't line-delimited JSON is rejected, not "best-efforted" into the DB.
- **Per-line `JSON.parse` in try/catch + zod `safeParse` per line** (fragility rule 4). Malformed lines are skipped and *counted and reported to the user*, never silently dropped and never fatal to the whole file. A file with zero valid messages is an error row, not an empty chat.
- **Prototype pollution**: zod schemas must strip unknown keys (no `.passthrough()`); never spread raw parsed objects into app objects; explicitly reject/ignore `__proto__` / `constructor` / `prototype` keys.
- **XSS**: ST message bodies legitimately contain raw HTML and ST renders it. Char renders through react-markdown + `rehype-sanitize` — **prove** that imported content is safe: fixture messages containing `<script>`, `<img src=x onerror=...>`, `<iframe>`, `javascript:` links, and markdown-wrapped HTML must render inert. Test in the component AND live in the browser. If the sanitize schema has a hole, fix it.
- **No ReDoS**: no unbounded regex over untrusted content.
- Filenames are untrusted: strip path separators, control chars, unicode direction overrides; cap length; never use the raw filename in a filesystem path or a response header.
- Nothing from the file is ever executed, evaluated, or written to disk.
- **Rate limit imports** per-user AND per-IP (burst + sustained), reusing `src/lib/billing/chat-rate-limit.ts`. Return 429 with a correct `Retry-After` (see `src/lib/billing/timing.ts` for the window↔Retry-After invariant).

**Egress (export):**
- **Rate limit per-user AND per-IP**, burst-proof — a compromised session or a scripted client must not be able to vacuum a whole account's history in a loop. 429 + `Retry-After`.
- Cross-user reads are impossible **by construction** at the data layer (scoped by `userId`), with an isolation test proving user B gets a 404/403, not user A's chat.
- Download response: `Content-Disposition: attachment` with a **sanitized** filename (no header injection via chat title — reuse/extend `exportFilename`), `X-Content-Type-Options: nosniff`, non-HTML content type.
- Confirm the session cookie's SameSite posture makes a cross-site drive-by download of someone's history impossible.
- Audit-log exports the way the admin export does; report failures through `src/lib/report-error.ts` (sanitized — never leak raw parse errors or file contents to the client).

**Storage integrity:**
- Bulk-insert the whole chat inside **one** `withChatTx` transaction — do NOT loop `appendMessage` (that's one advisory lock + one stats refresh per message). `seq` must come out dense from 0. Swipes go to `message_swipe`.
- **Idempotency**: a `source_hash` (hash of the uploaded file bytes) on `chat`, unique per user, so re-dropping the same file is a no-op the review screen reports as "already imported" instead of a duplicate. Needs a reviewed Drizzle migration (`docs/operations/db-migrations.md`).
- A failed import leaves nothing behind (transactional, or cleaned up).

## Flow / API shape

Two-step, with the server as the only source of truth:
- **Analyze (dry run)** — upload → parse → return the review model (per file: title, character auto-match, message count, date range, skipped-line count, group-chat/duplicate/unparsable status). Writes nothing.
- **Commit** — the client re-sends the same files plus the chosen lineage per file. The server **re-parses and re-validates from scratch** and never trusts the analysis payload or any client-supplied ids.

(If you find a cleaner shape than re-sending the bytes — a short-lived server-side staging record, say — propose it in the plan. The non-negotiable is that the commit path re-validates everything server-side.)

## UI

- Follow `vercel-react-best-practices`, `web-design-guidelines`, `building-components`/`vercel-composition-patterns`, and the project's shadcn + controlled-input conventions (no react-hook-form; derive on the server over client effects; no god components).
- Drop zone + review table + confirm. Accessible (keyboard, focus, labels, `role="alert"` on errors), responsive (see the mobile conventions in the codebase), no layout shift.
- **Every state is designed, not just the happy path**: empty, loading, partial success ("3 of 5 imported, 2 skipped — here's why"), rate-limited, oversized file, unparsable file, unresolved character, group chat, duplicate. Loading a chat list must distinguish "couldn't load" from "empty" (fragility rule 7, `Loaded<T>`).
- On success, land the user in the imported chat.

## Code quality (non-negotiable, from CLAUDE.md)

Exhaustive `switch` → `assertNever`. Env flags via `src/lib/env-flags.ts`. Single-source constants — every cap is a named constant, imported not copied, with a drift-guard test if two sites must agree. zod at every boundary. Closed sets as discriminated unions, not parallel string lists. Isolation enforced in the data layer. `noUncheckedIndexedAccess` — no `!`. No raw `pgPool`. `npx tsc --noEmit` and `npm run lint` clean.

## Testing — the bar (testing matters most here)

**Real data.** I run a SillyTavern container on port **8000**. Use its real chat files as fixtures:
- Colima is my Docker runtime — `colima start` first if the daemon isn't up (`docker context` to check), then `docker ps`.
- Find the ST container, locate its data dir (typically `…/data/default-user/chats/<Character>/<chat>.jsonl`), and `docker cp` a representative spread out: a short chat, a long one (hundreds of messages), one with swipes, one with system/hidden messages, one with unicode/emoji, one group chat.
- **Privacy**: copy real chats to the scratchpad for live testing only. Commit only small **synthetic or redacted** fixtures — do not check my personal chat logs into the repo.
- Ask me if you can't reach the container.

**Automated** — add `npm run test:chat-import` (and extend `npm run test:chat-export`), covering happy path AND failure/security paths:
- Parser: no header line; corrupt JSON lines; empty file; zero-message file; truncated final line; BOM/CRLF; huge single line; deeply nested `extra`; `__proto__`/`constructor` keys; both `send_date` shapes; missing/garbage `send_date`; `swipe_id` out of range; `swipes` disagreeing with `mes`; `is_system` handling; unicode/emoji/RTL; a 10k-message file against the caps.
- Group-chat detection → skipped, never imported.
- Storage: dense `seq`, swipe invariant holds, `hidden` preserved, memory pointers land at the end, no opener seeded, `version`/CAS intact, one transaction.
- Idempotency: same file twice → one chat.
- **Security**: cross-user isolation both ways (B cannot import into A's lineage; B cannot export A's chat); client-supplied lineage/chat ids rejected; rate limit → 429 + `Retry-After` on burst, per-user and per-IP; over-cap files rejected; malformed multipart rejected; export contains no admin/billing fields; export filename can't inject a header.
- **Round-trip**: ST `.jsonl` → import → export → semantically identical ST `.jsonl` (roles, order, hidden, swipes, swipe_id). Then re-import the exported file into the **real ST container** and confirm ST accepts it.
- XSS: hostile-content fixtures render inert.
- `npm run test:route-guard`, `npm run test:2fa` if you touch auth, plus the existing suites you might disturb.

**Live browser testing is required — use `/browse`.** Not just "it compiles". Drive the real UI on a dev server and include **error paths, not only success**:
- import a real ST chat end-to-end and send a reply in it afterwards;
- a malformed file; an oversized file; a wrong-extension file; a group chat; a chat whose character doesn't exist; a duplicate re-import; a rate-limit hit;
- the exported file downloads, opens, and re-imports into ST;
- the XSS fixture renders inert (check the DOM, not just the screenshot);
- mobile viewport.
Show me screenshots/evidence per path. Do not use my running `next dev` — boot a separate port with an isolated `NEXT_DIST_DIR` (dev-server etiquette in CLAUDE.md), and never `next build` against the live `.next`.

## Docs & ops

- Update `docs/` (architecture doc for the import/export contract + the ST mapping table), tick `docs/roadmap/sillytavern-parity/st-feature-gaps.md:13`, and CLAUDE.md if an invariant changed.
- Any new env var/limit → `.env.production.example` + `docs/operations/deployment.md` + `npm run check:env`.
- New failure paths report through `src/lib/report-error.ts`.

## Reporting

Be honest: what's tested vs. not, what you couldn't verify, what you deliberately deferred. Never claim "perfect". If you hit a genuine ambiguity or a decision that's mine (scope, security posture, data model), **ask me before building**, not mid-build.
