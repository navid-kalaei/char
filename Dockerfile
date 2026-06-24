# syntax=docker/dockerfile:1
# Production image for the char Next.js app. Multi-stage so the final image only
# carries the standalone server output (+ static assets), not the build toolchain.

# ── deps: install full deps (incl. dev) for the build ────────────────────────
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# ── builder: compile the Next standalone server ──────────────────────────────
FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json next.config.mjs tsconfig.json \
     postcss.config.mjs tailwind.config.ts .eslintrc.json ./
COPY src ./src

# NEXT_PUBLIC_* values are inlined into the client bundle at BUILD time, so they
# must be present here (not just at runtime). Pass them as build args.
ARG NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=0
ENV NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=$NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION
ARG NEXT_PUBLIC_POSTHOG_KEY=
ENV NEXT_PUBLIC_POSTHOG_KEY=$NEXT_PUBLIC_POSTHOG_KEY
ARG NEXT_PUBLIC_POSTHOG_HOST=https://us.i.posthog.com
ENV NEXT_PUBLIC_POSTHOG_HOST=$NEXT_PUBLIC_POSTHOG_HOST
ARG NEXT_PUBLIC_TURNSTILE_SITE_KEY=
ENV NEXT_PUBLIC_TURNSTILE_SITE_KEY=$NEXT_PUBLIC_TURNSTILE_SITE_KEY
# Discord community funnel — the invite URL drives every Discord surface (nav,
# footer, modal, nudges, showcase); a blank value self-hides them all. The
# AUTH_ENABLED flag makes the "Continue with Discord" login button render (the
# server-side OAuth provider is enabled separately by DISCORD_CLIENT_ID/SECRET).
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
# Browser error reporting (GlitchTip/Sentry). The client DSN is inlined at build
# time; blank disables browser error capture. The SERVER DSN (SENTRY_DSN) is a
# RUNTIME var set in compose — not needed here.
ARG NEXT_PUBLIC_SENTRY_DSN=
ENV NEXT_PUBLIC_SENTRY_DSN=$NEXT_PUBLIC_SENTRY_DSN

RUN npm run build

# ── runner: minimal runtime ──────────────────────────────────────────────────
FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

RUN addgroup -S nodejs && adduser -S nextjs -G nodejs

COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Drizzle migration SQL — the standalone bundle includes the migrator code
# (src/db/migrate.ts, imported by instrumentation) but not the .sql files, which
# it reads from ./migrations at boot. drizzle-kit itself is NOT needed at runtime.
COPY --chown=nextjs:nodejs migrations ./migrations

# Per-user data lives here and is mounted as a volume in compose. Pre-create it
# owned by the app user so writes succeed on a fresh volume.
RUN mkdir -p data/users && chown -R nextjs:nodejs data

USER nextjs
EXPOSE 3000
CMD ["node", "server.js"]
