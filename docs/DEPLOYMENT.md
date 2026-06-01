# Deploying loob to a server

This guide hosts loob with Docker behind **your existing host nginx** (you
terminate TLS). The stack runs three containers on a private network:

| Container | Role | Exposure |
| --- | --- | --- |
| `loob-app` | Next.js app | **127.0.0.1:3000** only (host nginx proxies to it) |
| `loob-st` | SillyTavern engine | **internal network only** — never published |
| `loob-postgres` | Auth + user store | **internal network only** — never published |

`https://loob.chat` → host nginx → `127.0.0.1:3000` → loob → (internal) ST + Postgres.

Persistent data lives in named Docker volumes: `loob-pgdata`, `loob-data`
(per-user app data), `loob-st-data`, `loob-st-plugins`, `loob-st-extensions`.

---

## 1. Prerequisites

- A server with Docker Engine + the Compose plugin.
- The repo cloned to the server.
- DNS: `loob.chat` A/AAAA record → the server.
- A TLS cert for `loob.chat` (your existing nginx setup).

## 2. Configure environment

```bash
cp .env.production.example .env.production
# then edit .env.production and fill in EVERY CHANGE_ME value
```

Generate the secrets:

```bash
openssl rand -base64 32   # BETTER_AUTH_SECRET
openssl rand -hex 32      # ST_USER_SECRET
openssl rand -base64 24   # POSTGRES_PASSWORD / ST_ADMIN_PASSWORD
```

`.env.production` is gitignored — keep it on the server only.

> Email: to send password-reset / verification mail to real users, set
> `RESEND_API_KEY` and an `EMAIL_FROM` on a domain you've **verified in Resend**.
> Leave `RESEND_API_KEY` blank to disable email (admins can still reset at /admin).

## 3. Build & start

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build
```

Check status / logs:

```bash
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs -f loob
```

The app is now listening on `127.0.0.1:3000` (not reachable from the LAN/public).

## 4. Host nginx reverse proxy

Add a server block on the host (terminate TLS with your cert), proxying to the
loopback port:

```nginx
# Only send `Connection: upgrade` for real WebSocket requests; everything else
# keeps keep-alive. Place this in the http{} context (once).
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name loob.chat;

    ssl_certificate     /etc/ssl/loob.chat/fullchain.pem;
    ssl_certificate_key /etc/ssl/loob.chat/privkey.pem;

    # Chat responses can stream; don't buffer and allow long-lived requests.
    proxy_buffering off;
    proxy_read_timeout 3600s;
    client_max_body_size 25m;   # character cards / avatar uploads

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        $connection_upgrade;
    }
}

server {
    listen 80;
    listen [::]:80;
    server_name loob.chat;
    return 301 https://$host$request_uri;
}
```

`Host` + `X-Forwarded-Proto` matter: loob's auth checks the request origin
against `BETTER_AUTH_TRUSTED_ORIGINS`, and production cookies are `Secure`, so
the app must see the request as `https://loob.chat`.

Reload nginx: `nginx -t && systemctl reload nginx`.

## 5. SillyTavern admin bootstrap (one-time)

loob signs into ST as the admin account named by `ST_ADMIN_HANDLE` /
`ST_ADMIN_PASSWORD` to provision per-user ST accounts. On a fresh ST volume you
must create/secure that admin account once. ST is intentionally not exposed, so
bootstrap it over a temporary local tunnel:

```bash
# From the server, forward the ST port locally without publishing it publicly:
docker compose -f docker-compose.prod.yml exec st sh -c 'echo ST up'   # sanity
# Temporary access from your laptop over SSH:
#   ssh -L 9779:127.0.0.1:0 ...   # OR briefly add a published port to the st
# service, create + password the admin user in the ST UI to match
# ST_ADMIN_HANDLE / ST_ADMIN_PASSWORD, then remove the published port and
# `up -d` again.
```

After the admin account exists and matches your env values, new loob signups are
provisioned automatically. (If provisioning ever fails, the lazy fallback in
`st-provision.ts` retries on the user's first ST touch.)

## 6. First user = admin

The **first account to register** on `https://loob.chat/signup` becomes the loob
admin and can manage users at `/admin`. Register yourself first.

## 7. Updates

```bash
git pull
docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build
```

Rebuilding is required after code changes. The `NEXT_PUBLIC_*` flags
(e.g. email-verification UI) are baked at build time, so changing them needs a
rebuild, not just a restart.

## 8. Backups

Back up the Docker volumes (especially `loob-pgdata`, `loob-data`,
`loob-st-data`). Example for Postgres:

```bash
docker compose -f docker-compose.prod.yml exec postgres \
  pg_dump -U loob loob > loob-$(date +%F).sql
```

## 9. Common operations

```bash
# Stop (data kept)
docker compose -f docker-compose.prod.yml down
# Stop AND wipe ALL data (destructive)
docker compose -f docker-compose.prod.yml down -v
# Tail one service
docker compose -f docker-compose.prod.yml logs -f st
```
