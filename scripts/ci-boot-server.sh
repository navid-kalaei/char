#!/usr/bin/env bash
# Boot (or RE-boot) the nightly CI dev server, then wait for it to answer.
#
# Why re-boot exists: one `next dev` process cannot serve the whole 17-suite
# HTTP gauntlet on a hosted runner — its compile cache only ever grows, and by
# suite ~11 the 7 GB VM is out of memory. Run 31145293007 died as a runner-level
# SIGTERM (OOM killed the runner agent); run 31147910796, with the node heap
# capped, starved Postgres instead ("Connection terminated" mid-suite). So
# nightly.yml boots a FRESH server per suite chunk (SUITE_CHUNK in
# ci-http-suites.mjs): same env, same DB, halved peak memory.
#
# Server env comes from the caller (job-level env in nightly.yml). Requires
# PORT and CHAR_BASE. Appends to server.log so the on-failure dump sees every
# boot.
set -euo pipefail
: "${PORT:?set PORT}"
: "${CHAR_BASE:?set CHAR_BASE}"

if pgrep -f "next dev -p ${PORT}" > /dev/null 2>&1; then
  echo "stopping previous server…"
  pkill -f "next dev -p ${PORT}" || true
  for i in $(seq 1 20); do
    pgrep -f "next dev -p ${PORT}" > /dev/null 2>&1 || break
    sleep 1
  done
  pkill -9 -f "next dev -p ${PORT}" 2>/dev/null || true
fi

# Unauthenticated get-session is a 200 (null session) once the auth route is
# genuinely compiled + serving. Accepting any 2xx-4xx here let a 404 served
# MID-COMPILE by the dev router pass the gate — the very next request (the
# seed's sign-in) then 404ed (run 31150307542). Demand the real 200.
#
# BOOT RETRY (run 32022262458): a dev server can come up WEDGED — alive,
# instrumentation loops running, but the app router persistently 404s API
# routes (the request log showed 180 straight seconds of get-session 404s
# each executing ~40ms of not-found app code, on a config that answers 200
# in 2s locally). Waiting longer never heals that state; a fresh boot does.
# So: bounded attempts, kill-and-reboot between them.
for attempt in 1 2 3; do
  nohup npx next dev -p "${PORT}" >> server.log 2>&1 &
  echo "waiting for server (boot attempt ${attempt})…"
  code=""
  for i in $(seq 1 90); do
    code=$(curl -s -o /dev/null -w "%{http_code}" "${CHAR_BASE}/api/auth/get-session" 2>/dev/null || true)
    if [ "$code" = "200" ]; then echo "server up after ${i}s (boot attempt ${attempt})"; exit 0; fi
    sleep 1
  done
  echo "boot attempt ${attempt} wedged (last get-session: ${code:-none}) — killing and re-booting"
  pkill -f "next dev -p ${PORT}" || true
  for i in $(seq 1 10); do
    pgrep -f "next dev -p ${PORT}" > /dev/null 2>&1 || break
    sleep 1
  done
  pkill -9 -f "next dev -p ${PORT}" 2>/dev/null || true
  sleep 2
done
echo "server failed to start after 3 boot attempts; logs:"
tail -50 server.log
exit 1
