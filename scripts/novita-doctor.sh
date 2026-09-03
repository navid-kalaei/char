#!/usr/bin/env bash
# novita-doctor — self-contained "is it my account or my code?" probe for Novita.
#
# Zero repo dependencies (curl + a POSIX shell). Safe to paste into a Novita
# support ticket, run on another machine, or run against a second API key.
#
# Incident write-up + the plan: docs/operations/novita-outage-2026-08-28.md
#
#   ./scripts/novita-doctor.sh              # key from scripts/.env or $NOVITA_API_KEY
#   ./scripts/novita-doctor.sh sk_xxx       # or pass it explicitly
#
# It separates the three things that look identical from the outside:
#   1. the key      — /v3/user must 200
#   2. the model    — the checkpoint must be listed with status 1
#   3. the SERVICE  — Novita runs two independent image paths, and as of
#                     2026-08-28 only one of them serves this account (nothing
#                     is announced and status.novita.ai does not monitor image
#                     generation, so it stays green through this):
#                       • /v3beta/<model>   (newer, per-model, SYNCHRONOUS) → 200
#                                            in ~1-4 s, real bytes back
#                       • /v3/async/txt2img (legacy custom-checkpoint queue,
#                                            the one our whole catalog uses)
#                                            → TASK_STATUS_QUEUED forever, then
#                                            "waiting in the queue for too long"
#                     Step 3 passing while step 4 hangs means the key, the
#                     balance and the account are ALL fine and the legacy
#                     queue is the broken thing.
# Note: a one-off 429 "failed to schedule worker" on step 3 is transient — rerun
# before concluding anything from it.
# Cost: one image (~$0.005) IF anything actually renders. Nothing renders, nothing bills.

set -u
KEY="${1:-${NOVITA_API_KEY:-}}"
if [ -z "$KEY" ] && [ -f "$(dirname "$0")/.env" ]; then
  KEY=$(sed -n 's/^NOVITA_API_KEY=//p' "$(dirname "$0")/.env" | tr -d '"'"'"' ' | head -1)
fi
[ -n "$KEY" ] || { echo "✗ no key: pass it as \$1, set NOVITA_API_KEY, or put it in scripts/.env"; exit 1; }

API=https://api.novita.ai
AUTH=(-H "authorization: Bearer $KEY")
JSON=(-H "content-type: application/json")
# A stock Novita checkpoint, deliberately NOT one of ours: if this fails, our
# catalog is not the variable.
MODEL="${NOVITA_DOCTOR_MODEL:-dreamshaper_8_93211.safetensors}"

echo "── 1. key + balance ─────────────────────────────────────────────"
curl -s "${AUTH[@]}" "$API/v3/user"; echo
curl -s "${AUTH[@]}" "$API/openapi/v1/billing/balance/detail"; echo
echo "   (balance unit is 1/10000 USD — 10000 = \$1.00)"

echo
echo "── 2. is $MODEL actually available? ─────────────"
curl -s "${AUTH[@]}" "$API/v3/model?filter.types=checkpoint&filter.query=${MODEL%%_*}&pagination.limit=50" \
  | tr ',' '\n' | grep -A1 -m5 "\"sd_name\"" | grep -E "sd_name|status" || echo "   (no match)"
echo "   status 1 = available. A missing/0 model would explain a stuck task."

echo
echo "── 3. NEWER per-model SYNCHRONOUS render — the control ──────────"
echo "   200 + an image_url = key, balance and account are all fine, and the"
echo "   problem in step 4 is the legacy queue, not us."
echo "   (a lone 429 'failed to schedule worker' here is transient — rerun)"
curl -s -o /tmp/novita-doctor-sync.json -w "   http=%{http_code}\n" -X POST "$API/v3beta/flux-1-schnell" \
  "${AUTH[@]}" "${JSON[@]}" \
  -d '{"response_image_type":"jpeg","prompt":"a red apple on a wooden table","width":512,"height":512,"image_num":1,"steps":4}'
head -c 300 /tmp/novita-doctor-sync.json; echo

echo
echo "── 4. ASYNC render — the endpoint our app uses ──────────────────"
SUBMIT=$(curl -s -X POST "$API/v3/async/txt2img" "${AUTH[@]}" "${JSON[@]}" -d "{
  \"extra\": { \"response_image_type\": \"jpeg\" },
  \"request\": {
    \"model_name\": \"$MODEL\",
    \"prompt\": \"a red apple on a wooden table\",
    \"negative_prompt\": \"blurry\",
    \"width\": 512, \"height\": 512, \"image_num\": 1,
    \"steps\": 20, \"guidance_scale\": 7, \"sampler_name\": \"Euler a\", \"seed\": 1
  }
}")
echo "   submit: $SUBMIT"
TASK=$(printf '%s' "$SUBMIT" | sed -n 's/.*"task_id":"\([^"]*\)".*/\1/p')
[ -n "$TASK" ] || { echo "   ✗ no task_id — submit itself was rejected (see above)"; exit 1; }

for i in $(seq 1 20); do
  sleep 6
  R=$(curl -s "${AUTH[@]}" "$API/v3/async/task-result?task_id=$TASK")
  ST=$(printf '%s' "$R" | sed -n 's/.*"status":"\([^"]*\)".*/\1/p')
  echo "   ${i}: $ST"
  case "$ST" in
    TASK_STATUS_SUCCEED)
      echo "   ✓ rendered: $(printf '%s' "$R" | sed -n 's/.*"image_url":"\([^"]*\)".*/\1/p')"
      echo; echo "VERDICT: Novita works. If the app still fails, it IS our code."; exit 0;;
    TASK_STATUS_FAILED)
      echo "   ✗ reason: $(printf '%s' "$R" | sed -n 's/.*"reason":"\([^"]*\)".*/\1/p')"
      echo; echo "VERDICT: the task was accepted and then failed — read the reason above."; exit 1;;
  esac
done
echo
echo "VERDICT: a STOCK checkpoint, minimal body, 512x512 / 20 steps never left"
echo "TASK_STATUS_QUEUED. If step 3 returned 200, the account and the key are"
echo "provably fine and Novita is simply not scheduling our custom-checkpoint"
echo "tasks — nothing in our request is the variable."
echo "Task id for a support ticket: $TASK"
exit 1
