# Build-Kontext: Repo-Root (docker build -f apps/runner/Dockerfile .)
FROM node:22-alpine

RUN apk add --no-cache ffmpeg yt-dlp && corepack enable

WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/runner/package.json apps/runner/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter @meshtube/runner --filter @meshtube/shared

COPY packages/shared packages/shared
COPY apps/runner apps/runner
COPY tsconfig.base.json ./

ENV WORK_DIR=/work
RUN mkdir -p /work

CMD ["pnpm", "--filter", "@meshtube/runner", "start"]
