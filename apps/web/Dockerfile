# The rdesk web app (React): static files served by Caddy on :8080. The API
# is its own image (apps/server/Dockerfile); a proxy in front sends /api, /ws,
# /updates, /download and /healthz there and the rest here, on one domain, so
# the app's cookies and same-origin checks work as they are
# (deploy/docker/routes.caddy).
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
RUN pnpm --filter @rdesk/web build

FROM caddy:2-alpine
COPY apps/web/docker/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /src/apps/web/dist /srv
# No root needed: port 8080, and Caddy keeps no state here.
USER 1000:1000
ENV XDG_DATA_HOME=/tmp XDG_CONFIG_HOME=/tmp
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO /dev/null http://127.0.0.1:8080/ || exit 1
