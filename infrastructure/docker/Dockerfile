# syntax=docker/dockerfile:1.7
# Một Dockerfile cho application images và migrator. Build context luôn là gốc Nx workspace.

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-alpine AS deps
WORKDIR /workspace
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --prefer-offline --ignore-scripts --no-audit --no-fund

# Migrator chỉ cần dependency production và Prisma CLI; không mang toàn bộ
# toolchain lint/test/build vào image triển khai.
FROM node:${NODE_VERSION}-alpine AS migrator-deps
WORKDIR /workspace
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --prefer-offline --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:${NODE_VERSION}-alpine AS builder
ARG APP
WORKDIR /workspace
COPY --from=deps /workspace/node_modules ./node_modules

# npm ci chặn lifecycle scripts, nên Prisma client phải được sinh tường minh
# trước khi Nx biên dịch api/worker.
COPY packages/db/prisma ./packages/db/prisma
RUN npx prisma generate --schema=packages/db/prisma/schema.prisma

COPY . .
ENV NX_DAEMON=false
ENV NX_CLOUD_ACCESS_TOKEN=""
RUN npx nx run "${APP}:prune" --configuration=production

# Migration chạy đúng một lần trên VPS sau backup và trước application deploy.
# Tách image riêng để API/worker không tranh migration lock khi khởi động song song.
FROM node:${NODE_VERSION}-alpine AS migrator
WORKDIR /workspace
ENV NODE_ENV=production
COPY --chown=node:node --from=migrator-deps /workspace/node_modules ./node_modules
COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node packages/db/prisma ./packages/db/prisma
USER node
CMD ["./node_modules/.bin/prisma", "migrate", "deploy", "--schema=packages/db/prisma/schema.prisma"]

FROM node:${NODE_VERSION}-alpine AS runner
ARG APP
ARG APP_HEALTH_PORT=3000
ENV APP=${APP}
ENV APP_HEALTH_PORT=${APP_HEALTH_PORT}
ENV NODE_ENV=production

# dumb-init chuyển SIGTERM tới Node; curl phục vụ API healthcheck. Worker và
# mock3pl chưa có HTTP endpoint; PID 1 dumb-init sẽ thoát ngay khi Node con chết.
RUN apk add --no-cache curl dumb-init
WORKDIR /app

COPY --from=builder /workspace/dist/apps/${APP}/package.json ./package.json
COPY --from=builder /workspace/dist/apps/${APP}/package-lock.json ./package-lock.json
RUN --mount=type=cache,target=/root/.npm \
    npm ci --prefer-offline --omit=dev --ignore-scripts --no-audit --no-fund
# Prisma client được generate ở builder (lifecycle scripts đã bị chặn), nên copy
# engine đúng platform sang runtime sau khi cài dependency đã prune.
COPY --chown=node:node --from=builder /workspace/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /workspace/dist/apps/${APP} ./
COPY --chown=node:node infrastructure/models ./infrastructure/models

RUN chown -R node:node /app
USER node
EXPOSE ${APP_HEALTH_PORT}

HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=3 \
  CMD if [ "$APP" = "api" ]; then \
        curl -fsS "http://127.0.0.1:${APP_HEALTH_PORT}/api/health"; \
      else \
        kill -0 1; \
      fi

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "main.cjs"]
