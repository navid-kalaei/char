# syntax=docker/dockerfile:1
# Production image for the char Next.js app. Node 24 on Debian (glibc) — NOT
# alpine/musl: native deps (onnxruntime-node via @huggingface/transformers, the
# Better Auth CLI's deps) have reliable glibc prebuilds, so nothing fails (or
# crashes silently) at build/runtime. Multi-stage so the final runtime image only
# carries the standalone server + static assets, not the toolchain.

# The major version lives here ONCE and must equal .nvmrc — a Dockerfile FROM
# can't read a file, so this is the one place the number is duplicated, and
# `npm run test:node-version` (in test:guards) fails if the two drift. That
# guard exists because they HAD drifted: .nvmrc said 20 and every CI workflow
# pinned 22 while the actual runtime image was 24, so CI validated the app on a
# Node it never runs on.
ARG NODE_VERSION=24

# ── deps: full deps (incl. dev) for the build + migrations ────────────────────
FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app
# Build toolchain so ANY native dep without a prebuilt binary compiles loudly at
# install time (rather than failing later at runtime). Removed from the final
# runtime image — this stage is build-only.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci

# ── builder: compile the Next standalone server ──────────────────────────────
FROM node:${NODE_VERSION}-bookworm-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
# Config the build needs. Tailwind 4 has no JS/TS config (CSS-first, via
# postcss.config.mjs), and ESLint uses the flat config (eslint.config.mjs) — the
# old tailwind.config.ts / .eslintrc.json were removed in those migrations.
COPY package.json package-lock.json next.config.mjs tsconfig.json \
     postcss.config.mjs eslint.config.mjs ./
COPY src ./src
# Root-level Sentry/GlitchTip init files imported by src/instrumentation.ts and
# next.config.mjs's withSentryConfig (server/edge/client) — required at build.
COPY sentry.server.config.ts sentry.edge.config.ts sentry.client.config.ts ./

# NEXT_PUBLIC_* values are inlined into the client bundle at BUILD time, so they
# must be present here (not just at runtime). Pass them as build args.
ARG NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=0
ENV NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=$NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION
ARG NEXT_PUBLIC_POSTHOG_KEY=
ENV NEXT_PUBLIC_POSTHOG_KEY=$NEXT_PUBLIC_POSTHOG_KEY
ARG NEXT_PUBLIC_POSTHOG_HOST=https://us.i.posthog.com
ENV NEXT_PUBLIC_POSTHOG_HOST=$NEXT_PUBLIC_POSTHOG_HOST
ARG NEXT_PUBLIC_POSTHOG_AUTOCAPTURE=
ENV NEXT_PUBLIC_POSTHOG_AUTOCAPTURE=$NEXT_PUBLIC_POSTHOG_AUTOCAPTURE
ARG NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE=
ENV NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE=$NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE
ARG NEXT_PUBLIC_TURNSTILE_SITE_KEY=
ENV NEXT_PUBLIC_TURNSTILE_SITE_KEY=$NEXT_PUBLIC_TURNSTILE_SITE_KEY
ARG NEXT_PUBLIC_FORCE_CAPTCHA=
ENV NEXT_PUBLIC_FORCE_CAPTCHA=$NEXT_PUBLIC_FORCE_CAPTCHA
# Discord community funnel + login button — build-time (inlined into the client).
ARG NEXT_PUBLIC_DISCORD_INVITE_URL=
ENV NEXT_PUBLIC_DISCORD_INVITE_URL=$NEXT_PUBLIC_DISCORD_INVITE_URL
ARG NEXT_PUBLIC_DISCORD_AUTH_ENABLED=
ENV NEXT_PUBLIC_DISCORD_AUTH_ENABLED=$NEXT_PUBLIC_DISCORD_AUTH_ENABLED
ARG NEXT_PUBLIC_DISCORD_CLICK_COOLDOWN_DAYS=
ENV NEXT_PUBLIC_DISCORD_CLICK_COOLDOWN_DAYS=$NEXT_PUBLIC_DISCORD_CLICK_COOLDOWN_DAYS
# Optional secondary social links shown in the footer / Settings → Community.
ARG NEXT_PUBLIC_SOCIAL_X_URL=
ENV NEXT_PUBLIC_SOCIAL_X_URL=$NEXT_PUBLIC_SOCIAL_X_URL
ARG NEXT_PUBLIC_SOCIAL_REDDIT_URL=
ENV NEXT_PUBLIC_SOCIAL_REDDIT_URL=$NEXT_PUBLIC_SOCIAL_REDDIT_URL
ARG NEXT_PUBLIC_SOCIAL_GITHUB_URL=
ENV NEXT_PUBLIC_SOCIAL_GITHUB_URL=$NEXT_PUBLIC_SOCIAL_GITHUB_URL
# Browser error reporting (GlitchTip/Sentry). Client DSN inlined at build time.
ARG NEXT_PUBLIC_SENTRY_DSN=
ENV NEXT_PUBLIC_SENTRY_DSN=$NEXT_PUBLIC_SENTRY_DSN
# Stripe publishable key (pk_…, safe to expose) — powers the in-sheet Payment
# Element. Blank = the top-up sheet falls back to hosted Checkout redirects.
ARG NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=
ENV NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=$NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY

RUN npm run build

# ── migrator: one-shot DB bootstrap (Better Auth → Drizzle) + status ──────────
# Has the full toolchain (node_modules + scripts + src + migrations) so the
# ordered migration runs from a built image — no per-deploy `npm ci`, runs on
# Node 24, and FAILS LOUD (non-zero exit) so a bad migration stops the deploy.
FROM deps AS migrator
WORKDIR /app
COPY package.json package-lock.json next.config.mjs tsconfig.json drizzle.config.ts ./
COPY src ./src
COPY scripts ./scripts
COPY migrations ./migrations
COPY sentry.server.config.ts sentry.edge.config.ts sentry.client.config.ts ./
ENV NODE_ENV=production
# db:setup = Better Auth CLI migrate (auth tables) → Drizzle migrate (app tables),
# ordered + idempotent; then print the applied/pending status for the deploy log.
CMD ["sh", "-c", "npm run db:setup && npm run db:migrate:status"]

# ── runner: minimal runtime ──────────────────────────────────────────────────
FROM node:${NODE_VERSION}-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
# Deploy traceability (R2): the commit this image was built from, surfaced by
# /api/health so "what is this environment running?" is one curl.
ARG GIT_SHA=
ENV GIT_SHA=$GIT_SHA

RUN groupadd -r nodejs && useradd -r -g nodejs nextjs

COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Drizzle migration SQL — the standalone bundle includes the migrator code
# (src/db/migrate.ts, imported by instrumentation) but not the .sql files, which
# it reads from ./migrations at boot. drizzle-kit itself is NOT needed at runtime.
COPY --chown=nextjs:nodejs migrations ./migrations

# Image-bundled runtime config read from disk at boot/first-use but NOT traced
# into the standalone bundle. Ships the DEFAULT card-moderation policy
# (config/moderation-policy.yaml) so a fresh deploy always has a valid, non-empty
# safety policy — the loader fails CLOSED on a missing/empty one. Override at
# runtime via CHAR_MODERATION_POLICY (e.g. a file on the data volume).
COPY --chown=nextjs:nodejs config ./config

# Per-user data lives here and is mounted as a volume in compose. Pre-create it
# owned by the app user so writes succeed on a fresh volume.
RUN mkdir -p data/users && chown -R nextjs:nodejs data

USER nextjs
EXPOSE 3000
CMD ["node", "server.js"]
