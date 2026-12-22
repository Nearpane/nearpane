# The rdesk web app (React): static files served by nginx on :8080. The API
# is its own image (apps/server/Dockerfile); a proxy in front sends /api, /ws,
# /updates, /download and /healthz there and the rest here, on one domain, so
# the app's cookies and same-origin checks work as they are (deploy/k8s:
# Traefik; deploy/docker: Caddy).
#
# Built from the repository root (the pnpm workspace):
#   docker build -f apps/web/Dockerfile -t rdesk-web .

FROM node:24-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/protocol/package.json packages/protocol/
RUN CI=1 pnpm install --frozen-lockfile --filter "@rdesk/web..." --reporter=silent
COPY apps/web apps/web
COPY packages packages
# The public address, e.g. https://rdesk.example.com: with it the blog gets
# canonical links, a sitemap.xml and robots.txt (apps/web/blog/plugin.ts).
ARG RDESK_SITE_URL=
# Optional search engine tokens (deploy/SEO.md): verification meta tags, and
# the IndexNow key file.
ARG RDESK_GOOGLE_SITE_VERIFICATION=
ARG RDESK_BING_SITE_VERIFICATION=
ARG RDESK_INDEXNOW_KEY=
# A hosted service's operator. With the first three set, this is a hosted
# build: the landing page with prices, the blog, and terms, privacy and
# refund pages under /legal/. Without them, the plain open-source build:
# `/` opens the login page, with no plans or prices anywhere
# (apps/web/blog/plugin.ts, apps/web/src/lib/hosted.ts).
ARG RDESK_OPERATOR_NAME=
ARG RDESK_OPERATOR_EMAIL=
ARG RDESK_OPERATOR_COUNTRY=
ARG RDESK_OPERATOR_ADDRESS=
RUN RDESK_SITE_URL="$RDESK_SITE_URL" \
    RDESK_OPERATOR_NAME="$RDESK_OPERATOR_NAME" \
    RDESK_OPERATOR_EMAIL="$RDESK_OPERATOR_EMAIL" \
    RDESK_OPERATOR_COUNTRY="$RDESK_OPERATOR_COUNTRY" \
    RDESK_OPERATOR_ADDRESS="$RDESK_OPERATOR_ADDRESS" \
    RDESK_GOOGLE_SITE_VERIFICATION="$RDESK_GOOGLE_SITE_VERIFICATION" \
    RDESK_BING_SITE_VERIFICATION="$RDESK_BING_SITE_VERIFICATION" \
    RDESK_INDEXNOW_KEY="$RDESK_INDEXNOW_KEY" \
    pnpm --filter @rdesk/web build

# nginx as an unprivileged user (uid 101), listening on 8080.
FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY apps/web/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY apps/web/docker/headers.conf /etc/nginx/rdesk-headers.conf
COPY --from=build /src/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO /dev/null http://127.0.0.1:8080/ || exit 1
