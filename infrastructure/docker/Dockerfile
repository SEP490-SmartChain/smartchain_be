# syntax=docker/dockerfile:1.7
# Một Dockerfile cho api, worker và mock3pl. Build context luôn là gốc Nx workspace.

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-alpine AS deps
WORKDIR /workspace
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund

FROM node:${NODE_VERSION}-alpine AS builder
ARG APP
WORKDIR /workspace
COPY --from=deps /workspace/node_modules ./node_modules
COPY . .
ENV NX_DAEMON=false
ENV NX_CLOUD_ACCESS_TOKEN=""
RUN npx nx run "${APP}:prune" --configuration=production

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
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY --from=builder /workspace/dist/apps/${APP} ./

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
