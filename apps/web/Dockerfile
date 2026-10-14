# Build-Kontext: Repo-Root (docker build -f apps/web/Dockerfile .)
# SvelteKit adapter-node: `vite build` erzeugt apps/web/build/, gestartet mit
# `node apps/web/build`. Single-Stage, damit die pnpm-Workspace-Symlinks
# (node_modules/.pnpm) zur SSR-Laufzeit intakt bleiben.
FROM node:22-slim

RUN corepack enable

WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter @meshtube/web --filter @meshtube/shared

COPY packages/shared packages/shared
COPY apps/web apps/web
RUN pnpm --filter @meshtube/web build

ENV NODE_ENV=production
# adapter-node liest PORT/HOST/PROTOCOL_HEADER, der SSR-Proxy API_URL aus der
# Umgebung (src/env.ts) — beim Start, nicht beim Build
ENV PORT=3000
EXPOSE 3000
CMD ["node", "apps/web/build"]
