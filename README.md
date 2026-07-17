# MeshTube

Dezentrale Videoplattform — YouTube-Alternative mit ActivityPub-Föderation
(PeerTube-kompatibel), Shorts, OIDC-SSO und eigener Transcoding-Infrastruktur.

> **Status:** Phase 0 (Grundgerüst). Roadmap siehe [PROMPTS.md](PROMPTS.md),
> Entwickler-Doku siehe [CLAUDE.md](CLAUDE.md).

## Voraussetzungen

- Node.js ≥ 22, pnpm ≥ 9
- Docker (für Valkey)
- ffmpeg/ffprobe (nur für den Transcoding-Runner)

## Quickstart

```bash
docker compose -f docker-compose.dev.yml up -d   # Valkey (Redis-kompatibel)
pnpm install
cp .env.example .env                             # optional, Defaults passen für Dev
pnpm dev
```

- Web-Frontend: http://localhost:5173
- API: http://localhost:3000/api/v1/healthz

## Struktur

| Pfad              | Inhalt                                               |
| ----------------- | ---------------------------------------------------- |
| `apps/server`     | Fastify-API (TypeScript, Drizzle ORM, SQLite/libsql) |
| `apps/web`        | SvelteKit-Frontend (Tailwind CSS 4, Dark Mode)       |
| `apps/runner`     | Transcoding-Runner (FFMPEG, ab Phase 3)              |
| `packages/shared` | Geteilte Zod-Schemas & Typen                         |
