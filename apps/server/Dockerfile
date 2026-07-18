# Build-Kontext: Repo-Root (docker build -f apps/server/Dockerfile .)
# Läuft wie im systemd-Setup über tsx (kein dist-Build — env.ts löst Pfade über
# import.meta.dirname auf). Migrationen laufen automatisch beim Start (index.ts).
FROM node:22-slim

# ffmpeg: Live-Standbilder (lib/liveThumbnail.ts) greifen Frames aus dem Stream
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*

RUN corepack enable

WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter @meshtube/server --filter @meshtube/shared

COPY packages/shared packages/shared
COPY apps/server apps/server

ENV NODE_ENV=production
EXPOSE 3000
CMD ["pnpm", "--filter", "@meshtube/server", "start"]
