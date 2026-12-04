# syntax=docker/dockerfile:1.7
# Multi-stage Dockerfile for @fin4ncy/web (SvelteKit @sveltejs/adapter-node)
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
ARG PUBLIC_API_BASE_URL=https://api.fin4ncy.app/api/v1
ARG VITE_API_BASE_URL=https://api.fin4ncy.app/api/v1
ENV PUBLIC_API_BASE_URL=$PUBLIC_API_BASE_URL
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL

COPY packages/shared ./packages/shared
COPY apps/web ./apps/web
RUN pnpm --filter @fin4ncy/web... build
RUN pnpm --filter @fin4ncy/web --prod deploy --legacy /prod/web

FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=::
ENV PORT=3000
RUN groupadd -r app && useradd -r -g app app

COPY --from=build --chown=app:app /prod/web ./

USER app
EXPOSE 3000
CMD ["node", "build/index.js"]
