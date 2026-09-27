# Backups

Der gesamte Zustand der Instanz liegt unter `./data/`:

| Pfad                           | Inhalt                                                       | Verlust bedeutet                   |
| ------------------------------ | ------------------------------------------------------------ | ---------------------------------- |
| `data/meshtube.db`             | SQLite-Datenbank (Nutzer, Videos-Metadaten, Kanäle, Chat, …) | alles außer den Mediendateien      |
| `data/meshtube.db-wal`, `-shm` | Write-Ahead-Log der Datenbank (gehört zu ihr, siehe unten)   | die letzten Änderungen             |
| `data/media/`                  | Originale, HLS, Thumbnails, Avatare                          | alle Medien (nicht reproduzierbar) |

## Empfehlung: Litestream für die Datenbank (kontinuierlich)

[Litestream](https://litestream.io) repliziert die SQLite-DB fortlaufend auf
S3-kompatiblen Speicher (auch MinIO, Backblaze B2, Hetzner Object Storage) —
Wiederherstellung bis auf Sekunden genau, ohne die Instanz anzuhalten.

`infra/litestream/litestream.yml` anpassen (Bucket + Zugangsdaten) und das
Compose-Profil starten:

```bash
docker compose -f docker-compose.prod.yml --profile backup up -d litestream
```

Wiederherstellung auf einem frischen Server:

```bash
docker run --rm -v "$PWD/data:/data" -v "$PWD/infra/litestream/litestream.yml:/etc/litestream.yml:ro" \
  litestream/litestream restore -if-replica-exists /data/meshtube.db
```

Wichtig: Litestream sichert **nur die Datenbank**. MeshTube schaltet die
Datenbank beim Start auf WAL mit `synchronous=NORMAL` und wartet bei einer
fremden Sperre bis zu 5 s (`src/db/index.ts`) — genau das, was Litestream
erwartet, kein Sonder-Setup nötig.

## Medien: rsync/restic (periodisch)

Die Mediendateien sind unveränderlich benannt (zeitgestempelte Dateinamen) —
inkrementelle Backups sind dadurch billig. Beispiel mit restic (dedupliziert,
verschlüsselt):

```bash
# einmalig
restic -r sftp:backup@backup-host:/srv/meshtube init
# als Cronjob (täglich reicht; nur neue Dateien werden übertragen)
restic -r sftp:backup@backup-host:/srv/meshtube backup ./data/media --tag meshtube-media
restic -r sftp:backup@backup-host:/srv/meshtube forget --keep-daily 7 --keep-weekly 4 --prune
```

Einfachste Variante (ohne Versionierung): `rsync -a --delete ./data/media/ backup-host:/srv/meshtube-media/`

## Konsistenter Voll-Snapshot (Alternative ohne Litestream)

SQLite darf im laufenden Betrieb nicht einfach wegkopiert werden: Die jüngsten
Änderungen stehen im WAL (`meshtube.db-wal`), nicht in der Hauptdatei — eine
Kopie nur von `meshtube.db` wäre unvollständig. Für einen konsistenten
DB-Snapshot das eingebaute Backup verwenden (es liest den WAL mit):

```bash
sqlite3 data/meshtube.db "VACUUM INTO 'backup/meshtube-$(date +%F).db'"
rsync -a data/media/ backup/media/
```

Bei angehaltenem Server genügt auch eine Dateikopie: Beim Herunterfahren
schreibt MeshTube den WAL in die Hauptdatei zurück (Checkpoint) — libsql tut
das beim Schließen nicht von selbst. Nach einem Absturz oder `kill -9` fehlt
dieser Schritt; dann `-wal` und `-shm` mitkopieren (SQLite holt die Änderungen
beim nächsten Öffnen nach) oder `VACUUM INTO` verwenden.

## Prüfen

Ein Backup, das nie wiederhergestellt wurde, ist keins: Regelmäßig die DB-Kopie
in einer Wegwerf-Umgebung starten (`DATABASE_URL=file:./restore-test.db pnpm
--filter @meshtube/server start`) und `GET /api/v1/healthz` prüfen.
