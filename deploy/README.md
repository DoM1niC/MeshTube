# MeshTube — Deployment-Beispiele

Zwei Wege in Produktion:

- **Docker (empfohlen)** — `docker-compose.prod.yml` im Repo-Root bringt Server,
  Web, Valkey und Caddy (automatisches HTTPS) hoch. Siehe unten.
- **Klassisch ohne Container** — systemd-Units + nginx (dieser Ordner). Valkey
  darf trotzdem im Container laufen.

## Docker (docker-compose.prod.yml)

```bash
cp deploy/.env.prod.example .env    # ausfüllen: MESHTUBE_DOMAIN, PUBLIC_BASE_URL, APP_SECRET
docker compose -f docker-compose.prod.yml up -d --build
```

- **Caddy** holt das TLS-Zertifikat automatisch (Let's Encrypt), sofern
  `MESHTUBE_DOMAIN` öffentlich auf den Host zeigt und 80/443 erreichbar sind.
  Für einen lokalen Test `MESHTUBE_DOMAIN=localhost` (interne CA).
- **Volumes:** `app-data` (SQLite-DB + Medien unter `/data`), `valkey-data`,
  `caddy-data`/`caddy-config` (Zertifikate). Für ein Backup diese Volumes sichern.
- **Reverse-Proxy:** Caddy reicht WebSockets (Livechat) automatisch durch;
  Security-Header fürs HTML setzt Caddy, für `/api` + `/media` die App (helmet).
- **Runner** (Transcoding) läuft separat: `apps/runner/Dockerfile` bzw.
  `docker-compose.dev.yml --profile runner` — Token vorher als Admin erzeugen.
- **Migrationen** laufen beim Serverstart automatisch; Health-Check über den
  Container-Healthcheck (`/api/v1/healthz`).

## Klassisch (systemd + nginx) — Übersicht

| Dienst             | Port   | Quelle                                 |
| ------------------ | ------ | -------------------------------------- |
| API (Fastify)      | 3000   | `pnpm --filter @meshtube/server start` |
| Web (adapter-node) | 3001   | `node apps/web/build/index.js`         |
| Runner (Transcode) | —      | `pnpm --filter @meshtube/runner start` |
| nginx (TLS, Proxy) | 80/443 | `nginx.conf.example`                   |

## Schritte

1. Repo nach `/opt/meshtube` klonen, Node ≥ 26 + pnpm ≥ 11 installieren,
   `pnpm install` ausführen.
2. `.env` im Repo-Root anlegen (siehe `.env.example`) — wichtig:
   `PUBLIC_BASE_URL=https://tube.example.org`, `APP_SECRET`, `REDIS_URL`.
3. Valkey starten: `docker compose -f docker-compose.prod.yml up -d valkey`
   (nur dieser Dienst, lauscht auf `127.0.0.1:6381`). Für den Betrieb eine
   eigene Config mit `requirepass` außerhalb des Repos anlegen (Vorlage
   `infra/valkey/valkey.conf`) und in der `.env` setzen:
   `VALKEY_CONF=/data/meshtube/valkey/valkey.conf`,
   `VALKEY_DATA=/data/meshtube/valkey/data`,
   `REDIS_URL=redis://:<passwort>@127.0.0.1:6381`.
4. Web bauen: `pnpm --filter @meshtube/web build`.
5. systemd-Units aus `deploy/systemd/` nach `/etc/systemd/system/` kopieren,
   Pfade/Domain anpassen, dann:
   `systemctl enable --now meshtube-server meshtube-web meshtube-runner`.
6. nginx: `deploy/nginx.conf.example` nach
   `/etc/nginx/sites-available/meshtube` kopieren, Domain + Zertifikate
   anpassen, aktivieren, `nginx -t && systemctl reload nginx`.

Migrationen laufen beim Serverstart automatisch. Health-Check:
`curl https://tube.example.org/api/v1/healthz`.

Hinweis Mobile-App: Die App spricht die Instanz direkt über
`https://tube.example.org` an (CORS ist serverseitig offen, Auth via Bearer).
