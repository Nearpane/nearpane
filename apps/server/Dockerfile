# The rdesk API (NestJS): accounts and dashboard API, signaling websockets,
# agent updates and downloads. The web app is its own image (apps/web/Dockerfile);
# a proxy in front sends /api, /ws, /updates, /download and /healthz here and
# the rest to the web app (deploy/docker/routes.caddy).
#
# Built from the repository root (the pnpm workspace):
#   docker build -f apps/server/Dockerfile -t rdesk-api .
#   docker run -e DATABASE_URL=postgresql://... -p 8080:8080 rdesk-api
#
# On start it applies database migrations (MIGRATE=0 skips that), then serves
# on $PORT (8080). For a full deployment with PostgreSQL, HTTPS and TURN, see
# deploy/docker/compose.yaml.

FROM node:24-bookworm-slim AS build
WORKDIR /src
RUN corepack enable
# Dependencies first, so code changes don't reinstall them.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/protocol/package.json packages/protocol/
RUN CI=1 pnpm install --frozen-lockfile --filter "@rdesk/server..." --reporter=silent
COPY apps/server apps/server
COPY packages packages
RUN pnpm --filter @rdesk/server build
# The server with production dependencies only.
RUN pnpm --filter @rdesk/server deploy --prod --legacy /out/server
# Prisma's CLI, for migrations at start (a dev dependency of the server, so
# not in /out/server), at the version the server pins.
RUN mkdir -p /out/prisma && cd /out/prisma && echo '{"private":true,"type":"module"}' > package.json && \
    npm install --omit=dev --no-audit --no-fund --loglevel=error \
      "prisma@$(node -p "require('/src/apps/server/package.json').devDependencies.prisma")"

FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    UPDATES_DIR=/updates \
    CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1
COPY --from=build /out/server /app/server
COPY --from=build /out/prisma /opt/prisma
COPY deploy/docker/prisma.config.ts /opt/prisma/
COPY deploy/server/rdesk-updates-sync.mjs /app/bin/rdesk-updates-sync.mjs
COPY --chmod=0755 deploy/docker/entrypoint.sh /usr/local/bin/rdesk-entrypoint
# Agent release files (deploy/docker/compose.yaml fills them, profile "updates").
RUN mkdir /updates && chown node:node /updates
USER node
WORKDIR /app/server
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["rdesk-entrypoint"]
CMD ["node", "--enable-source-maps", "dist/main.js"]
