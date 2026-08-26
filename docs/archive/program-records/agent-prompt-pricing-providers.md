# Agent prompt — pricing, naming, providers, fallbacks

> A self-contained brief to hand to a coding agent. Everything it needs is
> below; it does not need this conversation's history. Copy from the `---`
> fence to the end.
>
> **Model: `claude-opus-5` at `effort: "xhigh"`.** See the note after the
> prompt for why, and for what to change if you use a different model.

---

You are working in `/Users/navid/typescript/loob`, a Next.js + Postgres AI
character-chat app called Char. Read `CLAUDE.md` first — it is the contributor
guide and its rules are binding, especially the fragility guards, the security
invariants, and the "commit via the git-committer agent, only when asked" rule.

## Your task

Four things, in this order. Stop and ask before doing anything marked **ASK**.

1. **Providers and fallbacks** — currently not implemented at all.
2. **The two flat per-action prices** — still at 2× after a 3× repricing pass.
3. **Verification** — run the full gate set and report honestly.
4. **Docs** — update the two operations docs to match what you changed.

## Background you need

The house margin was raised from 2× to **3×** on 2026-08-16. `MARGIN_TARGET`
in `src/lib/billing/margin-policy.ts` is the single knob; `MARGIN_WARN` is
2.0. Every token and image catalog was repriced to 3× with
`npm run catalog:reprice -- <catalog> [--write]`, and model display names were
changed to state the real underlying model for legal reasons.

Two documents hold the full context. **Read both before starting:**

- `docs/operations/pricing-and-providers-inputs.md` — the open decisions,
  each with a recommendation. This is your specification.
- `docs/operations/margin-integrity-remaining-work.md` — the surrounding
  runbook, including the deployment traps in ST-1.

### Current state of the catalogs

Six models, each with **exactly one backend** (no failover anywhere):

```
char-prime     → aion-labs/aion-2.0                          showToUsers: true
char-rp        → aion-labs/aion-rp-llama-3.1-8b              showToUsers: true
char-saga      → sao10k/l3.3-euryale-70b                     showToUsers: true
char-screen    → qwen/qwen2.5-vl-72b-instruct                showToUsers: false
char-extract   → mistralai/mistral-small-24b-instruct-2501   showToUsers: false
char-concept   → z-ai/glm-5.2                                showToUsers: false
```

Three named credentials — `or-primary`, `or-secondary`, `openai-main` — all
hold the **identical** OpenRouter key. The names imply redundancy that does not
exist; one revoked key takes down every model.

Catalog files (all sops-encrypted except the dev and example ones):

```
data/char-models.staging.enc.yaml
data/char-models.production.enc.yaml     # scaffold, placeholder credentials
data/char-models.yaml                    # dev, gitignored
data/char-models.example.yaml            # committed template
data/image-models.{staging,production}.enc.yaml
data/image-models.yaml                   # dev, gitignored
data/image-models.example.yaml
```

## Task 1 — Providers and fallbacks

Read §A of `pricing-and-providers-inputs.md`. Apply its recommendations unless
the owner has answered otherwise:

- **A-2:** give every model a second backend that is the **same model on a
  second credential**. Same model means no user-visible behaviour change
  mid-conversation, and it covers the realistic failure (key or account
  problem) rather than a model being delisted.
- **A-3:** delete `or-secondary` and `openai-main` unless real distinct keys
  are supplied. A credential name that lies is worse than its absence, and
  `openai-main` should not claim OpenAI while pointing at OpenRouter.

**ASK before you start** whether a second real OpenRouter key exists. Without
one there is nothing to fail over *to*, and adding a second backend on the same
credential is theatre. If the answer is no, stop after A-3 and say so.

Things to get right:

- `npm run catalog:reprice` already prices a multi-backend model off its **most
  expensive** backend, because `allow_fallbacks: true` means any of them can
  serve. Re-run it after adding backends and check nothing moved unexpectedly.
- `MANAGED_PROVIDER_ORDER` in `src/lib/inference/provider.ts` pins OpenRouter
  *host* routing for managed calls. That is a different layer from catalog
  backends — do not conflate them.
- Backends carry an optional declared `cost`. A declared cost **sets the
  price** at 3×, so a stale one overcharges. `catalog:reprice` warns when a
  declared cost has drifted from live pricing; do not ignore that warning.

## Task 2 — The two flat prices

Read §E-1 and §E-2. Both constants live in
`src/lib/characters/creator-schema.ts` and both document themselves as
"sell = 2× the MEASURED cost", which is no longer the house rule.

- **E-1 `SUGGESTION_PRICE_MICRO`**: 1,400 → **2,100**. Mechanical. Update the
  doc comment's stated policy too.
- **E-2 `CREATOR_BUILD_PRICE_MICRO`**: **ASK.** The constant's own comment
  records that an ultra-tier portrait pushes build COGS from 16,665 to ~20,400,
  leaving today's 34,000 at **1.67×** for those users — already below the old
  2× rule. A flat 50,000 is 3× for standard tier but only 2.45× for ultra;
  **61,200** is the only flat number that honours "at least 3× for every user".
  Pricing by tier is the better answer. Do not pick one yourself.

Both are user-facing prices. Grep for every place they surface before changing
them.

## Task 3 — Verification

Run all of these and report the real result, including anything red:

```bash
npm run typecheck        # BOTH projects — never `npx tsc --noEmit` alone
npm run lint
npm run test:guards
npm test                 # vitest
npm run test:billing
npm run test:billing:breaker   # NOT in the test:billing chain
npm run test:images            # owns the image-catalog assertions; nightly-only in CI
npm run ci:local         # needs Postgres up: colima start, then the char-postgres container
```

Then validate every catalog the same way `deploy.sh` step 3/8 does:

```bash
for f in data/char-models.{staging,production}.enc.yaml data/image-models.{staging,production}.enc.yaml; do
  sops exec-file "$f" 'node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/check-catalog.mjs {}'
done
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/check-catalog.mjs data/char-models.example.yaml
```

Expected: staging and example pass; **both production catalogs exit 1** on
their `CHANGE_ME` placeholder credentials. That failure is correct and
deliberate — it is what stops a half-configured catalog reaching production.
Do not "fix" it by filling in a placeholder.

## Task 4 — Docs

Update `pricing-and-providers-inputs.md` to strike what you resolved, and
`margin-integrity-remaining-work.md` if you changed anything it describes.
Leave items you could not resolve clearly marked as still open.

## Traps that have already cost real time here

Each of these produced a real failure. None is hypothetical.

1. **The catalog YAML is seed-only.** Postgres (`char_catalog`) is the source
   of truth. `seedCatalogIfAbsent` writes the YAML only when the doc is
   **absent**, so on any already-deployed environment a YAML edit reaches
   nothing. Pushing a catalog change to a live environment is an explicit
   `npm run catalog:seed -- --force`, after diffing the DB doc against the YAML
   (a force seed clobbers admin edits). This cost two red staging deploys.

2. **Use `CHAR_SECRETS_KEY`, not `BETTER_AUTH_SECRET`.** The catalog's
   credentials block is re-encrypted on write and `secret-box` prefers
   `CHAR_SECRETS_KEY`. Seeding with the other key leaves a catalog the app
   cannot decrypt. Note that
   `grep -E '^(CHAR_SECRETS_KEY|BETTER_AUTH_SECRET)=' | head -1` returns
   whichever comes **first in the file** — grep does not order by pattern, and
   `BETTER_AUTH_SECRET` is first. Grep for the exact key you want.

3. **sops matches creation rules on the INPUT path.** `sops -e` from a temp
   file outside `data/` fails with "no matching creation rules found". Write
   the plaintext to its final `data/…enc.yaml` name, then `sops --encrypt
   --in-place`. To edit an existing encrypted file non-interactively, use
   `EDITOR=<script> sops <file>` so sops handles decrypt → edit → re-encrypt
   and the MAC.

4. **Only the `credentials` block is encrypted** in a catalog file; the model
   roster is plaintext by design so `git diff` shows catalog changes. After any
   edit, verify the credentials are still ciphered:
   `grep -c 'ENC\[AES256_GCM' <file>`.

5. **The catalog has an in-process cache.** A raw SQL `UPDATE` to
   `char_catalog` is invisible to `loadCharConfig` in the same process. Verify
   catalog changes with a direct SQL read, not through the app.

6. **`npm run test:billing` does not include `test:billing:breaker`.** CI runs
   it via `scripts/ci-db-suites.mjs`; a local `test:billing` does not. Run it
   explicitly.

7. **Next.js re-appends `.next-*/types` entries to `tsconfig.json`** during
   test runs. The existing glob already covers them — revert that file if it
   shows up modified.

## Rules

- **Do not push.** Commit only when asked, via the `git-committer` agent
  (`subagent_type: "git-committer"`), per `CLAUDE.md`. Note that `main` may
  already be several commits ahead of `origin/main`.
- **Do not touch production.** Production has no CI/CD and is not cut over.
  Both production catalogs are deliberately un-deployable scaffolds.
- **Do not invent a credential, a hostname, or a price.** If a value is
  missing, stop and ask. A placeholder that passes a check is worse than a
  failure that blocks a deploy.
- **Ship validation with any new credential or config**, per `CLAUDE.md`: a
  static check in `scripts/check-env.mjs` or `scripts/check-catalog.mjs`, plus
  a live preflight where the provider has an API. `check-catalog.mjs` already
  has a placeholder-credential guard handling both credential shapes — extend
  it rather than writing a second one.
- **Report honestly.** Say what you proved by running it, what you proved by
  reading, and what you did not do. If part of the scope is blocked, finish
  everything else and state plainly what you left and why. Never claim
  "perfect".

---

## Which model to use

**`claude-opus-5` at `effort: "xhigh"`.**

This is multi-file agentic coding against money paths, encrypted files, and a
deploy path — the workload Claude Opus 5 is strongest on, and `xhigh` is the
recommended starting effort for coding and agentic work. Set a large
`max_tokens` (64K+) so it has room to think and act across tool calls.

Three Opus 5 behaviours the prompt above is written to counter — keep these
sections if you re-edit it:

- **It expands scope.** The "Rules" section's do-not-invent and stop-and-ask
  clauses are the scope-discipline instruction; without them it tends to add
  steps you did not request.
- **It over-verifies if told to verify.** Task 3 lists the commands to run and
  nothing more. Do **not** add "double-check your work" or "use a subagent to
  verify" — on this model that language causes redundant work rather than
  better checking.
- **It delegates readily.** If your harness supports subagents, cap them. This
  task does not need a fan-out.

If you use a smaller model instead, `claude-sonnet-5` at `effort: "xhigh"` is
the reasonable step down — but the encrypted-file handling and the seed-only
trap are exactly where a weaker model produces confident wrong edits, so
verify its catalog changes yourself with the `check-catalog` loop in Task 3.
