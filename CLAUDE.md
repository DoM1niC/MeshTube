# MeshTube — Projektkontext

Dezentrale Videoplattform (YouTube-Alternative): ActivityPub-Föderation (PeerTube-kompatibel),
Shorts (TikTok-Style), OIDC-SSO + lokale Anmeldung, Transcoding über Runner, Capacitor-App.
Die Roadmap mit allen Phasen-Prompts steht in `PROMPTS.md` — dort nachlesen, welche Phase dran ist.

## Architektur & Stack

- **Monorepo** (pnpm workspaces):
  - `apps/server` — Fastify 5 + TypeScript API, Drizzle ORM, BullMQ (ab Phase 1)
  - `apps/web` — SvelteKit 2 (Svelte 5 Runes) + Tailwind CSS 4, adapter-node
  - `apps/runner` — Transcoding-Runner (FFMPEG), registriert sich per Token (Phase 3)
  - `packages/shared` — Zod-Schemas + Typen, wird als TS-Quelle konsumiert (kein Build)
- **DB:** SQLite über `@libsql/client` (bewusst NICHT better-sqlite3 — libsql ist N-API-basiert,
  kein node-gyp nötig). Später PostgreSQL (Phase 9); deshalb keine SQLite-Spezialitäten im Schema.
- **Valkey** (Redis-kompatibel, `valkey/valkey:latest`) via Docker (`docker-compose.dev.yml`),
  Anbindung mit ioredis; Env-Var heißt weiterhin `REDIS_URL`.
- Dev-Betrieb über `tsx` (kein Build-Schritt für Server/Runner); `build`-Scripts sind Type-Checks.

## Konventionen

- API-Prefix `/api/v1`, Fehlerformat immer `{ error: { code, message } }` (Codes UPPER_SNAKE).
- IDs: UUIDv7-Strings. Timestamps: Integer Unix-Millisekunden (`integer('..._at')`).
- Zod-Validierung an jeder Route-Grenze; Env-Validierung in `apps/server/src/env.ts` (Zod v4-Idiome:
  `z.url()`, `z.prettifyError`).
- Relative Pfade in Env-Vars (`DATABASE_URL`, `MEDIA_DIR`) werden gegen das **Repo-Root** aufgelöst
  (siehe `env.ts` / `repoRoot`), `.env` liegt im Repo-Root.
- Migrationen: `drizzle-kit generate` → SQL in `apps/server/drizzle/`; angewendet wird beim
  Serverstart automatisch (`runMigrations()`) oder manuell via `pnpm db:migrate`.
- Neue Fastify-Routen als Plugin-Datei unter `src/routes/`, Registrierung in `app.ts`.
- Svelte 5 Runes (`$props`, `$state`), keine Legacy-Syntax. UI-Texte auf Deutsch.
- Design: Dark Mode ist Default; Farb-Tokens in `apps/web/src/app.css` (`--color-surface*`,
  `--color-accent`, `--color-line`) — keine hartkodierten Hexwerte in Komponenten.

## Auth (Phase 1)

- Session-Auth mit HTTP-only-Cookie `mt_session` (30 Tage, Sliding Expiration),
  Token-Hash (SHA-256) in `sessions`-Tabelle → Sessions überleben Neustarts.
- Passwörter: Argon2id via `@node-rs/argon2` (N-API, kein node-gyp).
- Erster registrierter Nutzer (egal ob lokal oder OIDC) wird atomar `admin`.
- OIDC: `openid-client` v6, Authorization Code + PKCE. Routen
  `/api/v1/auth/oidc/login|callback`; redirect_uri wird aus `PUBLIC_BASE_URL` gebaut.
  Der Nutzer hat einen EIGENEN OIDC-Provider (kein Keycloak im Repo) — Konfiguration
  über `PATCH /api/v1/admin/settings` (oidcIssuerUrl, oidcClientId, oidcClientSecret,
  dann authOidcEnabled=true). Avatar-Sync vom `picture`-Claim (sharp → 256×256 WebP
  unter MEDIA_DIR/avatars/); Intervall-Sync via BullMQ-Scheduler (`oidcSyncIntervalMinutes`),
  nutzt Refresh-Tokens (offline_access, verschlüsselt at rest mit APP_SECRET).
- Instanz-Einstellungen: Key-Value in `instance_settings`, Service
  `src/services/settings.ts` (Cache + Change-Events). Schutzregel: nie beide
  Anmeldewege gleichzeitig deaktivierbar.
- Öffentliche Konfiguration: `GET /api/v1/instance/config` (Frontend rendert
  Login-Seite daraus).
- Web: SSR-Proxy in `src/hooks.server.ts` leitet `/api` + `/media` an den
  API-Server (env `API_URL`, Default localhost:3000); im Dev zusätzlich Vite-Proxy.
- Tests: `pnpm --filter @meshtube/server test` (Vitest, app.inject, Wegwerf-SQLite).

## Kanäle & Videos (Phase 2)

- Jeder Nutzer bekommt bei Registrierung einen Default-Kanal (Handle aus dem
  displayName sluggifiziert, Umlaute transliteriert); `ensureDefaultChannel`
  heilt Alt-Konten nach. Weitere Kanäle bis `maxChannelsPerUser` (Default 5).
- Video-Upload: Entwurf via `POST /api/v1/videos` → tus-Resumable-Upload auf
  `/api/v1/upload` (Metadatum `videoId`; nur mp4/mkv/webm/mov, Limit
  `maxUploadMb`). Nach Abschluss: Original unter `MEDIA_DIR/videos/<id>/`,
  Status `queued`, BullMQ-Job in Queue `transcode` (Worker kommt in Phase 3).
- Sichtbarkeit serverseitig erzwungen: `private` nur Owner/Admin (404 für
  andere), `unlisted` nur per Direktlink, nicht-`ready` nur Owner.
- Tags: normalisiert (lowercase, ohne #), max. 10, n:m über `video_tags`.
- Bilder (User-/Kanal-Avatar, Banner, Thumbnail): Client croppt mit Cropper.js,
  Server re-encodiert IMMER mit sharp zu WebP in fester Zielgröße
  (Avatare 256/512², Banner 1920×600, Thumbs 1280×720) — roher `image/*`-Body,
  Antwort `{ url }`.
- Web: `/upload` (Drag & Drop + tus-Progress + Metadaten), `/studio`
  (Video-Tabelle), `/studio/channels` (+ Edit mit Crop-Uploads),
  `/channel/[handle]` (Banner, Tabs Videos/Shorts/Über), `/watch/[id]`
  (Player-Platzhalter bis Phase 4), `/settings` (User-Avatar).

## Befehle

```bash
docker compose -f docker-compose.dev.yml up -d   # Valkey starten
pnpm install
pnpm dev          # Server (3000) + Web (5173) parallel; Vite proxied /api → :3000
pnpm build        # Type-Checks + Web-Produktionsbuild
pnpm lint         # ESLint (flat config, Root)
pnpm db:generate  # Drizzle-Migration aus Schema erzeugen
pnpm db:migrate   # Migrationen anwenden
```

Health-Check: `GET http://localhost:3000/api/v1/healthz` → `{ status, db, redis }`.

## Umgebung / Besonderheiten

- Getestet mit Node 26, pnpm 11. Daten liegen unter `./data/` (gitignored): SQLite-DB + Medien.
- Runner braucht `ffmpeg`/`ffprobe` im PATH (`pnpm --filter @meshtube/runner start`).

## Roadmap-Status

- [x] Phase 0 — Grundgerüst (Monorepo, Fastify, SvelteKit, Valkey, Drizzle, healthz)
- [x] Phase 1 — Auth (lokal + OIDC, erster User = Admin, Avatar-Sync)
- [x] Phase 2 — Kanäle, Upload (tus), Tags, Sichtbarkeit, Cropping
- [ ] Phase 3 — Transcoding-Runner (Token, FFMPEG → HLS, Shorts-Erkennung)
- [ ] Phase 4 — Frontend-Design, Player, Suche
- [ ] Phase 5 — Shorts-Feed
- [ ] Phase 6 — Admin-Panel
- [ ] Phase 7 — ActivityPub-Föderation (PeerTube)
- [ ] Phase 8 — Capacitor-App (Android/iOS)
- [ ] Phase 9 — PostgreSQL + Produktionshärtung
