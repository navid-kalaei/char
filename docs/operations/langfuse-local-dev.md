# Running the local Langfuse stack (dev)

Status: **current truth** (2026-07-17). Local-development runbook for the self-hosted
Langfuse instance used by the prompt-management **derived trace platform** (iteration 6).
This is the **dev** setup; production deployment is owned by Phase 2 and documented in
[`deployment.md`](deployment.md) §0/§8. Design + rationale:
[`../archive/prompt-management/langfuse-integration-plan.md`](../archive/prompt-management/langfuse-integration-plan.md).

> **An agent can act on this file alone.** The commands below are the whole workflow —
> you do not need to remember ports, project names, or the compose invocation.

---

## What this is (and is NOT)

- **Is:** a local, self-hosted Langfuse v3 stack (6 containers) that the `LangfusePlatform`
  adapter and its `test:langfuse` suite talk to during development. Langfuse is a **derived,
  best-effort trace sink** — Postgres stays the system of record (plan §0). The app behaves
  identically whether it is up or down.
- **Is NOT:** the app's own database (`char-postgres`), and **NOT** the unrelated project at
  `~/typescript/langfuse/` — that directory is a different project; do not start, stop, or
  touch it as part of this work. Everything for char lives here in the loob repo.

The stack files live in the repo root:
- `docker-compose.langfuse.yml` — the 6-service stack, all images **pinned to digests**
  (validated on Langfuse **v3.221.1**). Committed.
- `.env.langfuse.local` — bootstrap secrets for the stack (org/project/user + API keys).
  **Gitignored**; create it from `.env.langfuse.local.example` (see setup).

---

## One-time setup

1. **Container runtime is Colima** (not Docker Desktop). If `docker` isn't responding:
   `colima start`. The stack needs headroom — **8 GB RAM floor** (6 GB OOM-kills Postgres);
   this box runs Colima at 10 GB + 2 GB swap. See `check docker context` first.
2. **Create the stack env file** from the template and keep the two key pairs in sync:
   ```
   cp .env.langfuse.local.example .env.langfuse.local
   ```
   The `LANGFUSE_INIT_PROJECT_PUBLIC_KEY` / `_SECRET_KEY` in that file are what the stack
   provisions on first boot; the **same** pk/sk must be in `.env.local` as
   `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY` (see `.env.local.example`), because that is
   what the app/tests authenticate with.
3. **Point the app at it** — in `.env.local` (gitignored):
   ```
   LANGFUSE_HOST=http://localhost:3100
   LANGFUSE_PUBLIC_KEY=pk-lf-...        # must equal LANGFUSE_INIT_PROJECT_PUBLIC_KEY
   LANGFUSE_SECRET_KEY=sk-lf-...        # must equal LANGFUSE_INIT_PROJECT_SECRET_KEY
   ```
   Leave `CHAR_PROMPT_PLATFORM` **unset** (defaults to `fake`) so the app is unchanged; the
   adapter and its tests flip it to `langfuse` themselves. Keys are server-only — never
   `NEXT_PUBLIC_`.

---

## Start / stop / logs

Memorable npm scripts wrap the full `docker compose` invocation (project name
`char-langfuse`, kept separate from the `loob` compose project):

```
npm run langfuse:up      # start the 6-service stack (detached)
npm run langfuse:down    # stop + remove containers (keeps data volumes)
npm run langfuse:logs    # tail web + worker logs
```

To wipe all local Langfuse data (fresh org/project/traces), add `-v`:
`docker compose -p char-langfuse -f docker-compose.langfuse.yml down -v`.

---

## Verify it's up

```
curl -s http://localhost:3100/api/public/health          # => {"status":"OK","version":"3.221.1"}
```

- **Web console / UI:** http://localhost:3100 — login from `.env.langfuse.local`
  (`LANGFUSE_INIT_USER_EMAIL` / `_PASSWORD`).
- **Ports (all localhost-bound):** web `3100`; worker `31430`; ClickHouse `31423`/`31490`;
  MinIO S3 `31491`, console `31492`; Redis `31479`; Postgres `31432`. (Web is off `:3000` so
  it never collides with `next dev`.)

Boot takes ~30–60 s; the web container re-runs its init/bootstrap on start, so the first
health check may fail before it flips to 200.

---

## Running the Langfuse tests

`test:langfuse` (added in Phase 1) exercises the adapter against this local instance and
**skips cleanly when `LANGFUSE_HOST` is unset** — so:

```
npm run langfuse:up      # instance must be up, or the suite skips (false green)
npm run test:langfuse    # runs writeTrace / deleteTraces against http://localhost:3100
```

If the suite reports "skipped", the stack isn't up or `LANGFUSE_HOST` isn't in `.env.local`.

Since the full-coverage tracing slice (2026-08-23) the suite also covers: the
**trace-coverage static guard** (every raw provider call site in `src/` traces or is
allowlisted — always runs, no Langfuse needed), FakePlatform **scores** +
`traceGeneration`, and live assertions that a trace carries `sessionId` /
`promptVersion` metadata and that `writeScore` lands a categorical `outcome` score.
In the UI this shows up as **Sessions** (`chat:<chatId>`, `studio:<id>`,
`build:<memberId>`, `deal:<id>` group whole flows), **Scores** on wand traces,
and — since the flow-nesting slice — **trace trees**: multi-stage flows
(creator builds, studio turns, chat turns, extraction passes, chat publishes,
each image generation) render as ONE trace with child observations per stage
(the waterfall view; see docs/architecture/prompts.md §Trace coverage for the
flow table).
Failed generations appear as ERROR-level traces. Trace input/output is clamped by
`CHAR_LANGFUSE_IO_CLAMP` (default 200k chars). Volume note: with chat replies,
summaries, extraction chunks and image renders all mirrored, trace volume is
roughly 3–4× the tasks-only era — the daily retention prune bounds age, but size
the Langfuse volumes accordingly.

`test:langfuse:retention` (Phase 3) covers the erasure gates against this instance: the
account-delete cascade reaching Langfuse (Postgres rows gone + trace gone), the retention
prune on the single-sourced `RAW_BODY_RETENTION_DAYS` window, and the **#8834 blob-deletion
gate** — it lists the MinIO bucket (S3 API on `127.0.0.1:31491`, creds from
`.env.langfuse.local`'s `MINIO_ROOT_*`) and asserts a deleted user's blobs are gone while a
second user's survive. It needs `DATABASE_URL` + `LANGFUSE_HOST` (skips cleanly without
either); the blob assertion additionally skips if MinIO can't be introspected. A fake-path
sub-test always runs.

```
npm run langfuse:up
npm run test:langfuse:retention   # ~3–5 min — polls the async worker queue for erasure
```

## See a real trace in the console

To eyeball a genuine task run in the Langfuse UI without clicking through the character
editor:

```
npm run langfuse:up      # stack must be up
npm run langfuse:demo    # runs a real enhance_description task → prints the trace URL
```

It drives a genuine run through the real executor into this local Langfuse with
`CHAR_FAKE_INFERENCE` (zero real spend — only the provider HTTP response is faked; the
metered reserve/settle/debit + `writeTrace` path runs for real), then prints a clickable
`…/project/<id>/traces/<run-id>` link. Unlike `test:langfuse:e2e` it asserts nothing and
**leaves the trace** (it cleans up only the throwaway Postgres rows). It sets
`CHAR_PROMPT_PLATFORM=langfuse` for its own process only, so you don't touch `.env.local`
or restart `next dev`.

---

## Troubleshooting

- **Postgres crash-loops / web hangs on queries** → OOM. `colima list` (need ≥ 8 GB); free
  RAM by stopping other stacks (e.g. `miso`). The VM having **no swap** is what turns slow
  into hard-killed.
- **`port is already allocated`** → another stack holds the port; the compose uses
  `127.0.0.1:314xx` to avoid the common ones, but check `docker ps` for collisions.
- **Keys return 401/000** → the pk/sk in `.env.local` must match the `LANGFUSE_INIT_*` keys
  in `.env.langfuse.local`. Re-create the stack (`down -v` then `langfuse:up`) after changing
  init keys, since they're only provisioned on a fresh Postgres.
- **The stack won't come back after a machine reboot** → `npm run langfuse:up` (data persists
  in named volumes).
