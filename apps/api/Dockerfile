# syntax=docker/dockerfile:1.7
# Multi-stage Dockerfile for @fin4ncy/api (API + BullMQ Worker)
# Build context: monorepo root (.)

FROM node:22-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@10.27.0 --activate

FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/db/package.json ./packages/db/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

FROM deps AS build
COPY packages/shared ./packages/shared
COPY packages/db ./packages/db
COPY apps/api ./apps/api
RUN pnpm --filter @fin4ncy/api... build
RUN pnpm --filter @fin4ncy/api --prod deploy --legacy /prod/api

FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN groupadd -r app && useradd -r -g app app

COPY --from=build --chown=app:app /prod/api ./
COPY --from=build --chown=app:app /app/packages/db/drizzle ./drizzle

USER app
EXPOSE 8080
CMD ["node", "dist/server.js"]
