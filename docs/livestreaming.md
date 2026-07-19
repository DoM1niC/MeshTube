# Livestreaming (Phase 10, MediaMTX)

MeshTube streamt live über einen **MediaMTX**-Server. Die Live-Wiedergabe läuft
**direkt** über MediaMTX (WebRTC/WHEP mit niedriger Latenz, HLS als Fallback) —
**kein Runner-Transcoding**. Der Runner kommt nur ins Spiel, wenn eine **Aufnahme**
nach dem Streamende als VOD gespeichert werden soll (dann läuft die fertige Datei
durch die normale Transcoding-Pipeline).

## Architektur

```
OBS / Browser ──(RTMP / WHIP / MoQ)──▶ MediaMTX ──(WHEP / HLS)──▶ Zuschauer
                                          │
                     Auth-Hook (HTTP) ────┤ POST /api/v1/internal/mediamtx/auth/<secret>
                     runOnReady/NotReady ─┤ POST /api/v1/internal/mediamtx/{ready,notready}/<secret>
                     Control-API (Poll) ◀─┘ Viewer-Zahlen, Live-Status, Kill
```

- **Pfad = Kanal-Handle.** Der Stream eines Kanals `@dominic` läuft auf dem
  MediaMTX-Pfad `dominic`. Der geheime Stream-Key steckt NIE im Pfad, sondern nur
  in den Publish-Credentials.
- **Auth-Hook** (`authMethod: http`): MediaMTX fragt bei jedem Publish/Read den
  MeshTube-Server. Publish braucht einen gültigen Stream-Key (oder ein
  kurzlebiges Browser-Ticket); Read ist offen (öffentliche Streams). Gesperrte
  Kanäle/Nutzer und deaktiviertes Livestreaming werden abgelehnt.
- **Status:** `runOnReady`/`runOnNotReady` melden live/offline sofort; zusätzlich
  gleicht ein 15-s-Reconciler die Control-API mit der DB ab (Backstop, falls die
  Hooks fehlen — z. B. Scratch-Image ohne Shell).
- **Absicherung des Auth-Endpoints:** ein Shared-Secret im URL-Pfad
  (`.../auth/<secret>`). MediaMTX bietet keinen HMAC-Header — deshalb Secret im
  Pfad + interne Erreichbarkeit. Das Secret wird im Admin-Panel gesetzt und muss
  mit der `mediamtx.yml` übereinstimmen.

## Admin-Konfiguration

Alles unter **Admin → Einstellungen → Livestreaming** (nichts in `.env`):

| Einstellung           | Bedeutung                                                    |
| --------------------- | ------------------------------------------------------------ |
| Livestreaming aktiv   | Schaltet das Feature global (Default: **aus**)               |
| Wer darf streamen?    | Alle Nutzer / nur freigeschaltete (`canLivestream`, Admins)  |
| Control-API-URL       | z. B. `http://127.0.0.1:9997` (serverseitig)                 |
| Auth-Secret           | Shared Secret; muss im `mediamtx.yml`-Auth-Pfad stehen       |
| RTMP-Ingest-URL       | dem Streamer gezeigt, z. B. `rtmp://host:1935`               |
| WebRTC-Basis          | WHIP/WHEP, z. B. `http://host:8889`                          |
| HLS-Basis             | z. B. `http://host:8888`                                     |
| MoQ-Basis             | optional, z. B. `https://host:8892`                          |
| Aufnahme-Verzeichnis  | vom Server lesbarer Pfad für VOD (leer = keine VODs)         |

Livestreaming lässt sich nur mit gesetzter Control-API-URL aktivieren. Solange es
aus ist, erscheint kein „Live"-Eintrag in der Navigation und `/live/*` liefert 404.

Nutzer-Freischaltung (bei „nur freigeschaltete"): **Admin → Nutzer → Streaming**.

## MediaMTX starten

Wir nutzen das eigene 3DNS-Build.

### Docker (empfohlen)

```bash
# Secret muss der Admin-Einstellung „Auth-Secret" entsprechen
MESHTUBE_MTX_SECRET=dev-mediamtx-secret \
  docker compose -f docker-compose.dev.yml --profile live up -d --build
```

Aufnahmen landen unter `./data/recordings` → Admin-Einstellung
„Aufnahme-Verzeichnis" = `./data/recordings`.

### Nativ

```bash
mediamtx infra/mediamtx/mediamtx.yml
```

Die `mediamtx.yml` bringt localhost-Defaults mit (Auth-Secret `dev-mediamtx-secret`).
Für Docker/Produktion werden Server-Adresse + Secret über die Umgebungsvariablen
`MTX_AUTHHTTPADDRESS`, `MESHTUBE_SERVER_URL`, `MESHTUBE_MTX_SECRET` überschrieben.

> **Wichtig:** Das Secret in `mediamtx.yml` (bzw. `MESHTUBE_MTX_SECRET`) muss exakt
> dem Admin-Feld „Auth-Secret" entsprechen — sonst lehnt der Server jeden
> Publish/Read mit 401 ab.

## Streamen

**Studio → Meine Kanäle → „Live gehen"** (`/studio/live/<channelId>`):

- **OBS/RTMP:** Server = RTMP-Ingest-URL, „Stream Key" = `<handle>?pass=<KEY>`.
  Den Key erzeugt/rotiert man dort (Klartext nur einmal sichtbar).
- **OBS/WHIP (WebRTC, ab OBS 30):** Einstellungen → Stream → Plattform „WHIP",
  Server = WHIP-URL (`http://host:8889/<handle>/whip`), **Bearer-Token = der
  Stream-Key `mts_…`**. Der Key steht hier NICHT in der URL, sondern im
  Bearer-Token-Feld (bzw. als Basic-Auth-Passwort). Externe WHIP-/MoQ-Clients
  authentisieren sich genauso.
- **Browser (WHIP):** „Kamera starten"/„Bildschirm teilen" — nutzt ein
  kurzlebiges Publish-Ticket, der Key muss dafür nicht angezeigt/eingegeben werden.
- **MoQ:** URL wird angezeigt (nur Browser, HTTPS nötig — MediaMTX-Doku beachten).
- **Live-Statistik:** Bitrate (aus dem Control-API-`bytesReceived`-Delta), Codecs,
  Zuschauer; beim Browser-Publishing zusätzlich FPS/Auflösung/Encoder aus
  `RTCPeerConnection.getStats()`.

Zuschauer sehen den Stream unter **`/live/@<handle>`** (WHEP, HLS-Fallback), plus
Live-Badge auf der Kanalseite und eine „Jetzt live"-Sektion auf der Startseite und
unter `/live`.

## Fehlersuche

- **`authentication failed: … connect: connection refused` (MediaMTX-Log):** Der
  MeshTube-Server läuft nicht bzw. ist von MediaMTX aus nicht erreichbar. Server
  starten (`pnpm dev`) und prüfen, dass `authHTTPAddress` auf die richtige Adresse
  zeigt (nativ: `127.0.0.1:3000`, Docker: `host.docker.internal:3000`).
- **OBS „connect failed" / 401:** Meist stimmt das Secret nicht — Admin-Feld
  „Auth-Secret" muss exakt dem Secret in `mediamtx.yml` entsprechen. Oder
  Livestreaming ist aus / das Konto ist nicht freigeschaltet / der Stream-Key ist
  veraltet (neu erzeugen).
- **Stream bleibt „offline" trotz Publish:** `runOnReady`-Hook konnte den Server
  nicht erreichen (Scratch-Image ohne curl/Shell). Der 15-s-Reconciler holt das
  nach, sobald die Control-API (`mediamtxApiUrl`) erreichbar ist.

## Live-Benachrichtigungen

Geht ein Kanal live, bekommen seine Abonnenten (notifyLevel ≠ „none") eine
Glocken-Benachrichtigung + Push (`/live/@handle`). Ein 30-min-Cooldown pro Kanal
verhindert Spam bei flackernden Streams. (`notifyFollowersOfLive`, getriggert von
`setStreamLive(true)`; Notification-Typ `live`.)

## Aufnahme → VOD

Setzt der Streamer „Stream aufzeichnen und als VOD speichern", sichert der Server
nach dem Streamende die Aufnahme: alle Segmente seit Streambeginn werden per
ffmpeg-concat verlustfrei (`-c copy`) zusammengefügt (ein einzelnes Segment wird
direkt kopiert), als Video-Original nach MEDIA_DIR gelegt und über einen normalen
Transcode-Job verarbeitet — identische Pipeline wie ein Upload. Das Video ist erst
„nicht gelistet"; der Kanal-Inhaber wird benachrichtigt (Notification-Typ
`vod-ready`) und veröffentlicht es aus dem Studio. Scheitert das Zusammenfügen,
wird auf das jüngste Segment zurückgefallen.

## Admin-Moderation

**Admin → Live** listet laufende Streams (Zuschauer, seit wann) und erlaubt das
zwangsweise Beenden („Beenden" → MediaMTX-Publisher wird gekickt).

## Ohne Docker/Valkey

Für einen schnellen lokalen Test reichen `pnpm dev` + `mediamtx infra/mediamtx/mediamtx.yml`
— **Valkey ist nicht zwingend**: OBS-Publishing (Key), Browser-Publishing
(In-Memory-Ticket-Fallback), Live-Status (`runOnReady`-Hook), Zuschauerzahlen
(Control-API) und der Chat (lokaler Fan-out) funktionieren auch ohne Valkey. Nur der
15-s-Reconciler-Backstop und der Multi-Instanz-Chat-Fan-out brauchen Valkey/BullMQ.

## Ports (MediaMTX-Defaults)

| Dienst      | Port      |
| ----------- | --------- |
| RTMP        | 1935      |
| HLS         | 8888      |
| WebRTC      | 8889 (+ 8189/udp ICE) |
| MoQ         | 8892      |
| Control API | 9997      |

## Produktion hinter NGINX

Vorlage: [`infra/mediamtx/nginx-live.conf.example`](../infra/mediamtx/nginx-live.conf.example)
— eine Subdomain (z. B. `live.example.org`) bedient WHIP/WHEP **und** HLS;
NGINX routet nach URL-Muster (`…/whip|whep` → :8889, Rest → :8888).

Kurzfassung:

1. Conf kopieren, `live.example.org` + TLS-Pfade ersetzen, vHost aktivieren.
2. Firewall: **UDP 8189** freigeben (WebRTC-Media läuft per ICE direkt zu
   MediaMTX, nicht über NGINX) und in `mediamtx.yml`
   `webrtcAdditionalHosts: [live.example.org]` setzen.
3. RTMP: Port 1935 direkt freigeben **oder** TCP-Passthrough über das
   `stream {}`-Modul (Beispiel in der Vorlage).
4. Admin-Einstellungen: WebRTC-Basis + HLS-Basis = `https://live.example.org`,
   RTMP-Ingest `rtmp://live.example.org:1935`, Control-API bleibt intern
   (`http://127.0.0.1:9997` — niemals ungeschützt exponieren).
5. MoQ (optional) kann nicht über NGINX laufen (WebTransport/QUIC) — UDP 8892
   direkt freigeben.

CORS setzt MediaMTX selbst — in NGINX keine eigenen `add_header`-CORS-Zeilen
ergänzen (sonst doppelte Header → Browser blockt).

### Getrennte Hosts (MediaMTX ≠ MeshTube-Server)

Läuft MediaMTX auf einem eigenen Streaming-Server, sind drei Dinge anders
(alles in der Vorlage vorbereitet):

1. **Control-API übers Netz:** eigener TLS-Port `8997` mit IP-Allowlist —
   nur die IP des MeshTube-API-Servers darf zugreifen (`allow <IP>; deny all;`).
   Admin-Einstellung „Control-API-URL": `https://live.example.org:8997`.
   Zusätzlich in `mediamtx.yml` `apiAddress: 127.0.0.1:9997` setzen (der
   Default `:9997` lauscht sonst auf allen Interfaces!).
2. **Auth-Hook umdrehen:** MediaMTX muss den MeshTube-Server erreichen →
   `MTX_AUTHHTTPADDRESS=https://<meshtube-domain>/api/v1/internal/mediamtx/auth/<secret>`.
3. **VOD-Aufnahmen:** `mediamtxRecordDir` muss vom **MeshTube-Server** lesbar
   sein (z. B. NFS/SSHFS-Mount) — sonst leer lassen (keine VODs).

Noch dichter geht es mit WireGuard/Tailscale zwischen beiden Hosts — dann
bleibt die Control-API komplett privat und Punkt 1 entfällt.
