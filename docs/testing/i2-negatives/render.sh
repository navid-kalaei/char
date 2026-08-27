#!/bin/zsh
# I2 A/B render matrix: pony `realistic` row, fixed seeds, hands-visible prompt.
# Mirrors src/lib/images/generate.ts:305-327 (qualityPrefix + negativeDefault joined server-side).
set -e
PHASE="$1"; NEG="$2"
QP="score_9, score_8_up, score_7_up, source_realistic, adult"
P="1girl, adult woman, solo, standing, both hands raised in front of chest, open palms facing viewer, fingers spread, holding a coffee cup in one hand, looking at viewer, casual sweater, cafe interior, natural window light"
OUT="${OUT_DIR:-/tmp/i2-renders}"; mkdir -p "$OUT"
for SEED in 101 202 303 404; do
  node scripts/novita-image.mjs \
    --model ponyRealism_v22MainVAE_822476.safetensors \
    --prompt "$QP, $P" --negative "$NEG" \
    --width 832 --height 1216 --steps 32 --guidance 6 --sampler "DPM++ 2M Karras" \
    --seed $SEED --format png --out "$OUT/${PHASE}-seed${SEED}.png" ${DRY:+--dry-run}
done
