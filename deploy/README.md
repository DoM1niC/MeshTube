# MeshTube — Deployment-Beispiele

Beispielkonfigurationen für eine klassische Produktions-Installation ohne
Container (Valkey darf gern im Container laufen).

## Übersicht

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
3. Valkey starten (z. B. `docker compose -f docker-compose.dev.yml up -d`
   oder als eigener Dienst).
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
