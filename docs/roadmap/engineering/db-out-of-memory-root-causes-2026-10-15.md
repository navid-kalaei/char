# "Database out of memory" — root-cause investigation (2026-10-15)

**Symptom reported:** constant "out of memory" errors blamed on the database in
local dev; doubt about ORM / pool / query correctness.

**Verdict:** Postgres never ran out of memory. The ORM and pool usage are sound.
The errors come from (1) the Mac itself being out of memory, which kills the
Next dev server and stalls the Colima VM, and (2) a Postgres 18 behaviour that
crash-restarts the whole database whenever a `docker exec … psql` exits badly.
The avatar store is the one genuine database problem: 11 GB of full-size PNGs
that account for 97 % of all disk reads, but it is a load problem, not the
cause of the crashes.

---

## Evidence gathered

| Check | Result |
|---|---|
| `docker logs char-postgres` (10 days), grep for `out of memory` / `could not allocate` / `terminated by signal` | **0 hits** |
| Prod + staging host `5.78.204.241` (`journalctl -k`, `free -m`, all three Postgres logs) | no OOM kills, 5 GB available, no Postgres memory errors |
| Dev Postgres container | 345 MB RSS, 9 connections (1 active, 8 idle), stock config (`shared_buffers` 160 MB, `work_mem` 4 MB, `max_connections` 100) |
| App pools | ONE `pg.Pool` (`src/lib/auth/db.ts`, `max: 10`); every raw `pgPool.connect()` in `instrumentation-node.ts` releases in `finally`; advisory locks are all `pg_advisory_xact_lock` / try-lock-with-unlock; no transaction spans a model call |
| Node crash reports (`~/Library/Logs/DiagnosticReports/node-2026-10-15-*.ips`, 7 that day) | 2 × `v8::internal::Heap::FatalProcessOutOfMemory` with only ~500 MB resident; 5 × `abort()` after `process.exit()` (the pg-pool `'error'` → Sentry exit chain) |
| Host memory at time of investigation | 16 GB RAM; Colima VM pinned at 8 GB (Langfuse stack ≈ 3 GB of it); swap **8.7 GB of 9.2 GB used**; `next dev` sizes its heap to 50 % of RAM = 8 GB (`node_modules/next/dist/cli/next-dev.js`) |
| Postgres error histogram (10 days) | 50 × `the database system is not yet accepting connections`, 15 × `the database system is in recovery mode` — all clustered around two crash-restarts |

---

## Root cause 1 — the host is out of memory; the dev server dies first

A 16 GB Mac is running an 8 GB VM plus a dev server that is allowed an 8 GB heap,
plus a browser. Swap is nearly exhausted. Two consequences:

1. **V8 "out of memory" aborts.** Both OOM crash reports show the process at
   ~500 MB resident, far below any heap limit: V8 could not get pages from the
   OS. This is a host-memory failure, not a heap leak and not a database read.
2. **VM stalls → pg connect timeouts → process exit.** Under pressure the VM
   stalls, idle pg clients lose their socket, `pg-pool` emits `'error'`, nothing
   listened, Sentry's fatal handler called `process.exit()`. That is the
   `libc++abi … mutex lock failed` crash (5 of 7 that day). The uncommitted
   `pool.on("error")` in `src/lib/auth/db.ts` (guard: `src/lib/auth/db.test.ts`)
   is the correct fix for this half.

**Fixes**
- Commit the `pool.on("error")` handler.
- `npm run langfuse:down` unless running `test:langfuse` (≈ 3 GB back).
- Consider a smaller Colima VM, or `NODE_OPTIONS=--max-old-space-size=4096` for
  `next dev` so two 8 GB tenants are not promised on a 16 GB machine.

## Root cause 2 — Postgres 18 crash-restarts on any failed `docker exec … psql`

In the `pgvector/pgvector:pg18` image, `postgres` is **PID 1**
(`cat /proc/1/comm` → `postgres`). Every `docker exec char-postgres psql …` is
therefore reaped by the postmaster as a child it never forked. PG 18's
postmaster (`process_pm_child_exit`, `src/backend/postmaster/postmaster.c`,
REL_18_STABLE):

```c
/* We don't know anything about this child process. That's highly unexpected… */
else {
    if (!EXIT_STATUS_0(exitstatus) && !EXIT_STATUS_1(exitstatus))
        HandleChildCrash(pid, exitstatus, _("untracked child process"));
    else
        LogChildExit(LOG, _("untracked child process"), pid, exitstatus);
}
```

An exit status other than 0 or 1 (psql exit 2 = connection failure; or death by
signal, e.g. SIGPIPE from `| head`, or a killed `docker exec` client) triggers
`HandleChildCrash`: SIGQUIT to every backend, shared memory reset, crash
recovery. Every pooled connection in the app is severed at once.

Confirmed in the log, twice:

```
2026-10-15 20:59:33 UTC [1] LOG:  untracked child process (PID 25484) exited with exit code 2
2026-10-15 20:59:33 UTC [1] LOG:  terminating any other active server processes
2026-10-15 20:59:41 UTC [1] LOG:  issuing SIGKILL to recalcitrant children
2026-10-15 21:01:33 UTC [1] LOG:  all server processes terminated; reinitializing
2026-10-15 21:01:34 UTC [1] LOG:  database system was interrupted …
2026-10-14 13:50:48 UTC [1] LOG:  untracked child process (PID 112155) exited with exit code 2
```

Every `psql` run during this investigation produced its own
`untracked child process … exited with exit code 0` line, so the mechanism is
live for every exec, and `.claude/settings.local.json` allows `docker exec *`
to agents. Prod runs the same image and `scripts/backup.sh` runs `pg_dump`
inside the container, so an interrupted backup would crash-restart prod the
same way.

**Fix (one line per compose file, dev + prod):**

```yaml
  postgres:
    init: true   # tini becomes PID 1; exec'd processes reparent to it, not to postmaster
```

## Root cause 3 (load, not crash) — avatars are 11 GB of full-size PNGs

`src/db/schema/avatar.ts` says avatars are "kilobyte-scale". Measured:

| | |
|---|---|
| `character_avatar` rows | 3 069 |
| Total blob bytes | 10 GB (table 11 GB incl. TOAST, 24 live heap rows' stats lost at the crash) |
| Average / max blob | 3.3 MB / 5.9 MB |
| Encoding | 2048 px edge, PNG level 9 (`MAX_OUTPUT_EDGE` in `src/lib/image-validation.ts`) |
| Where shown | Discover card (3:4 tile, a few hundred px wide), peek thumbnail (32 × 40 px) |
| Share of ALL disk reads since the stats reset | **96.7 %** (11 GB vs 0.4 GB for every other table combined; a few GB of that was this investigation's own full scan — the app's ~300 fetches still read ≈ 1 GB) |
| 20 parallel avatar fetches (test script) | 7.0 s, 111 MB, +120 MB RSS, **V8 heap unchanged** (bytes land in off-heap Buffers) |
| Serving | plain `<img>` via `FadeInImage`, `Cache-Control: max-age=3600` — no resize, re-pulled hourly and on every devtools-cache-disabled reload |

Consequences: ~100× more bytes per fetch than the display needs; 30 avatars
evict the entire 160 MB `shared_buffers` so everything else goes back to disk;
11 GB in every `pg_dump` / pre-deploy backup; page-cache churn inside the 8 GB
VM. It did **not** cause the V8 OOMs (off-heap) or the recovery-mode errors.

**Fix shape (one seam):**
1. In `putAvatar` (`src/lib/characters/character-store.ts`) resize to a 512 px
   edge before hashing and storing — avatars get their own cap, separate from the
   general image seam's 2048.
2. One-shot backfill: re-encode the existing rows, rewrite `avatar_hash` on
   their cards, drop the old blobs, `VACUUM FULL character_avatar`.
3. Serve by content hash instead of card id so the route can send
   `Cache-Control: public, max-age=31536000, immutable`.
   (Or move avatar bytes to R2 like generated images.)

## Secondary — unbounded `listCharacters` on hot pages

`listCharacters(userId)` (`src/lib/characters/characters.ts`) loads every
lineage's current card. The admin dev account has 2 853 lineages and 17 023
`character_pointer` rows, so Discover (`src/app/(public)/(discover)/page.tsx`),
the library index, lorebook pages and the usage page each pull ≈ 8 MB of card
JSON per render. Page it or select only what the caller needs.

## Also observed (harmless, noted for completeness)

- `user` table: 80 634 sequential scans in a day (140 rows; planner's correct
  choice for a tiny table — Better Auth session lookups).
- `/dev/shm` is the Docker default 64 MB; no "could not resize shared memory
  segment" errors seen, so parallel workers are not hitting it yet.
- Table statistics (`pg_stat_*`) are zeroed by each crash-restart, so
  `n_dead_tup = 0` / `last_autovacuum = never` on `character_avatar` are
  artefacts, not bloat evidence.

## Recommended order

1. Commit `pool.on("error")` (`src/lib/auth/db.ts`).
2. ✅ (2026-10-17) `init: true` on the `postgres` service in `docker-compose.yml` and
   `docker-compose.prod.yml`.
3. Free host RAM: `npm run langfuse:down` when not needed; cap the dev heap.
4. Avatar cap + backfill + immutable hash-addressed serving.
5. Page `listCharacters`.

## Sources

- PG commit introducing the "untracked child process" wording (Heikki Linnakangas, 28a520c0b7):
  https://git.sharpetronics.com/sharpetronics/PostgreSQL/src/commit/28a520c0b77325a97bafd0f57cc7bd0dd523b71e
- PG 18 `postmaster.c`: https://raw.githubusercontent.com/postgres/postgres/REL_18_STABLE/src/backend/postmaster/postmaster.c
- Next dev heap sizing: `node_modules/next/dist/cli/next-dev.js` (`totalMemInMB * 0.5`)
