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
              runOnAvailable/Unavailable ─┤ POST /api/v1/internal/mediamtx/{ready,notready}/<secret>
                     Control-API (Poll) ◀─┘ Viewer-Zahlen, Live-Status, Kill
```

- **Pfad = Kanal-Handle.** Der Stream eines Kanals `@dominic` läuft auf dem
  MediaMTX-Pfad `dominic`. Der geheime Stream-Key steckt NIE im Pfad, sondern nur
  in den Publish-Credentials.
- **Auth-Hook** (`authMethod: http`): MediaMTX fragt bei jedem Publish/Read den
  MeshTube-Server. Publish braucht einen gültigen Stream-Key (oder ein
  kurzlebiges Browser-Ticket); Read ist offen (öffentliche Streams). Gesperrte
  Kanäle/Nutzer und deaktiviertes Livestreaming werden abgelehnt.
- **Status:** `runOnAvailable`/`runOnUnavailable` melden live/offline sofort (offline mit 30 s Gnadenfrist); zusätzlich
  gleicht ein 15-s-Reconciler die Control-API mit der DB ab (Backstop, falls die
  Hooks fehlen — z. B. Scratch-Image ohne Shell).
- **Absicherung des Auth-Endpoints:** ein Shared-Secret im URL-Pfad
  (`.../auth/<secret>`). MediaMTX bietet keinen HMAC-Header — deshalb Secret im
  Pfad + interne Erreichbarkeit. Das Secret wird im Admin-Panel gesetzt und muss
  mit der `mediamtx.yml` übereinstimmen.

## Admin-Konfiguration

Alles unter **Admin → Einstellungen → Livestreaming** (nichts in `.env`):

| Einstellung          | Bedeutung                                                   |
| -------------------- | ----------------------------------------------------------- |
| Livestreaming aktiv  | Schaltet das Feature global (Default: **aus**)              |
| Wer darf streamen?   | Alle Nutzer / nur freigeschaltete (`canLivestream`, Admins) |
| Control-API-URL      | z. B. `http://127.0.0.1:9997` (serverseitig)                |
| Auth-Secret          | Shared Secret; muss im `mediamtx.yml`-Auth-Pfad stehen      |
| RTMP-Ingest-URL      | dem Streamer gezeigt, z. B. `rtmp://host:1935`              |
| WebRTC-Basis         | WHIP/WHEP, z. B. `http://host:8889`                         |
| HLS-Basis            | z. B. `http://host:8888`                                    |
| MoQ-Basis            | optional, z. B. `https://host:8892`                         |
| Aufnahme-Verzeichnis | vom Server lesbarer Pfad für VOD (leer = keine VODs)        |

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
MESHTUBE_SERVER_URL=http://127.0.0.1:3000 MESHTUBE_MTX_SECRET=dev-mediamtx-secret \
  mediamtx infra/mediamtx/mediamtx.yml
```

Der Auth-Hook in der `mediamtx.yml` zeigt auf localhost (Secret `dev-mediamtx-secret`),
für Docker/Produktion über `MTX_AUTHHTTPADDRESS` überschreiben. `MESHTUBE_SERVER_URL`
und `MESHTUBE_MTX_SECRET` (Live/Offline-Hooks) sind immer zu setzen: MediaMTX startet
Hooks ohne Shell und kennt kein `${VAR:-default}` — fehlen sie, gehen die Hooks ins
Leere und nur der 15-s-Abgleich bemerkt Start und Ende.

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
- **Android-App:** Studio → Live → „Mit der Kamera live gehen" — WHIP mit
  Kamera + Mikrofon und demselben Publish-Ticket wie der Browser, Zoom über alle
  Linsen, Auflösung/Bildrate/Bitrate und Codec (H.264, H.265/AV1 mit
  Hardware-Encoder) wählbar (Details: `docs/mobile.md`). Zuschauer in der App spielen HLS, gibt es keins (WHIP ohne
  Fallback), per WHEP.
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
- **Stream bleibt „offline" trotz Publish:** `runOnAvailable`-Hook konnte den Server
  nicht erreichen (Scratch-Image ohne curl/Shell). Der 15-s-Reconciler holt das
  nach, sobald die Control-API (`mediamtxApiUrl`) erreichbar ist.

## Übertragungsqualität (Studio → Live-Dashboard)

Beim Senden per **WHIP blockiert nichts, wenn Pakete verloren gehen** — UDP
kennt keinen Gegendruck. OBS meldet deshalb seelenruhig „Ausgelassene Frames 0
(0,0 %)", `netstat` zeigt auf beiden Seiten null Fehler, und trotzdem kommt beim
Zuschauer ein löchriger Bitstrom an, aus dem der Decoder kein Keyframe mehr
zusammenbaut. Über RTMP (TCP) gäbe es das nicht: Dort staut sich der Puffer und
OBS wirft sichtbar Frames weg.

Das Live-Dashboard zeigt deshalb, was **tatsächlich am Server ankommt** —
Quelle sind die inbound-RTP-Zähler der MediaMTX-Control-API
(`/v3/webrtcsessions/list`), verrechnet zu Raten in `services/liveHealth.ts`
(In-Memory-Ringpuffer, ~1 h; kein DB-Schreibvorgang alle paar Sekunden für einen
Verlauf, den nach dem Stream niemand mehr ansieht). Endpunkt:
`GET /api/v1/live/studio/:channelId/health`, nur für Kanalverwalter — Bitrate
und Encoder-Kennung sagen etwas über die Leitung und die Software des Streamers
aus.

Die Warnungen leitet der Server ab, nicht das Diagramm:

| Warnung                                                    | Bedeutung                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packet-loss` (ab 0,1 %) / `packet-loss-critical` (ab 1 %) | Pakete gehen unterwegs verloren. Schon geringe Werte zerstören ganze Videobilder, weil WHIP nicht erneut sendet. Bitrate senken oder RTMP nutzen.                                                                                                                   |
| `jitter` (ab 50 ms)                                        | Laufzeitschwankungen — ruckelt auch ohne Verlust.                                                                                                                                                                                                                   |
| `no-video`                                                 | Es kommt nur Ton an.                                                                                                                                                                                                                                                |
| `bitstream-unreadable`                                     | Video kommt an, aber MediaMTX findet keinen Sequence-Header (`codecProps.width = 0`). **Kein Netzwerkproblem:** Der Encoder liefert etwas, das sich nicht korrekt paketieren lässt. Beobachtet mit `FFmpeg VAAPI AV1` über OBS-WHIP — mit H.264 tritt es nicht auf. |

Die letzte Zeile ist der Grund für die Tabelle: Für den Zuschauer sieht beides
gleich aus (kein Bild), die Abhilfe ist aber gegensätzlich — bessere Leitung
gegen anderen Encoder.

## Zuschauerzählung

`readers.length` aus der Control-API wäre die naheliegende Zahl und ist **zu
hoch**. Dort steht alles drin, was den Pfad mitliest:

- unsere **eigenen ffmpeg-Zugriffe** (Live-Standbild, Auflösungs-Probe) — sie
  erscheinen als HLS-Session mit User-Agent `Lavf/…`,
- HLS-Sessions, die niemand mehr abruft (MediaMTX räumt sie erst nach 30 s
  ohne Anfrage ab, im Log „closed: inactive") — ein Player, der nach einem
  Fehler die Playlist neu lädt, hat so kurz zwei,
- jede WHEP-Session einzeln, also auch die eines Zuschauers, dessen Player
  gerade neu verbindet.

`services/liveViewers.ts` zählt deshalb selbst: WHEP- und MoQ-Sessions im
Zustand `read` plus HLS-Zuschauer ohne unsere Werkzeuge, letztere **nach
Client-IP zusammengefasst** — der kurze Doppelgänger nach einem Neuladen bleibt
so ein Zuschauer. MoQ läuft direkt zu MediaMTX (nicht über den Reverse-Proxy)
und zählt wie WHEP je Session.

Bei WebRTC ist diese Zusammenfassung nicht möglich: Die WHEP-Anfragen laufen
über den Reverse-Proxy, `remoteAddr` ist für alle dessen Adresse. Dort zählt die
Session — was passt, weil eine WHEP-Session genau einem Player entspricht.

Die Zahl hängt an jeder Antwort der Live-Seite und wird von jedem Zuschauer alle
5 s gepollt; ein gemeinsamer **2-Sekunden-Cache** hält die Control-API-Last
konstant statt linear zur Zuschauerzahl. Fallen die Session-Listen aus (ältere
MediaMTX-Version), fällt die Zählung auf `readers.length` zurück — eine zu hohe
Zahl ist besser als gar keine.

## HLS-Fallback: nur wo er hingehört

Wer per WHIP sendet, hat sich für Sub-Sekunden-Latenz entschieden. Ein stiller
Absturz des Players auf HLS wäre dort kein Fallback, sondern ein anderer Stream:
5–10 s hinter dem Chat, Reaktionen zeitversetzt. Deshalb:

- **WebRTC- und MoQ-Ingest → keine `hlsUrl`** in `PublicLiveStream`. Der Player weicht
  nicht aus, sondern zeigt einen Fehler, der die Ursache benennt.
- **RTMP/SRT/RTSP-Ingest → HLS immer.** Dort liegt die Latenz ohnehin im
  Sekundenbereich, HLS kostet nichts.
- **Schalter im Live-Dashboard** (`live_streams.hlsFallback`): erlaubt HLS auch
  bei WHIP — für Zuschauer, deren Browser WHEP nicht abspielen kann.

Womit gerade gesendet wird, steht in `live_streams.ingestProtocol` (aus
MediaMTX' `source.type`). Gesetzt wird es beim Live-Gehen und vom 15-s-Reconciler
nachgezogen; ist es unbekannt (Control-API weg, Altbestand), gilt HLS als erlaubt
— lieber ein Fallback zu viel als ein Zuschauer ohne Bild. Die Regel steckt in
`hlsAllowedFor()`.

## Kurze Abbrüche: Gnadenfrist und ICE-Restart

Ein Netzwechsel am Handy (WLAN → Mobilfunk), ein Wackler der Leitung oder OBS'
automatisches Neuverbinden trennen den Publisher für Sekunden. Früher war das
ein Streamende mit allem, was dazugehört: VOD aus dem halben Stream, Chat
geleert (falls eingestellt), beim Wiederkommen ein zweiter „Stream".

**ICE-Restart (Browser + App).** WHIP und WHEP heilen einen abgerissenen
Netzweg, ohne die Sitzung neu aufzubauen (`#lib/webrtc.ts`, Android
`live/webrtc/IceRestart.kt`): neue ICE-Zugangsdaten per `PATCH` an die
Sitzungs-URL (`Location` der POST-Antwort, `application/trickle-ice-sdpfrag`),
MediaMTX antwortet mit seinen neuen Daten und Kandidaten. Gegen MediaMTX
gemessen: gleiche Session, die Daten fließen weiter, der Pfad geht nicht
offline. Ausgelöst bei `disconnected`/`failed` und sofort bei einem
Netzwechsel (`online`, Network Information API, Android `NetworkMonitor`).
Trägt der Restart nicht (404 = Sitzung weg), folgt der komplette Neuaufbau.
pion gibt eine Sitzung erst nach ~30 s ohne ICE auf. Der Reverse-Proxy muss
`PATCH`/`DELETE` auf `/<handle>/whip|whep/<session>` durchreichen (die Vorlagen
tun das). `close()` meldet die Sitzung per `DELETE` ab — vorher hing sie bis zum
ICE-Timeout in MediaMTX und zählte als Zuschauer.

**Gnadenfrist (Server).** `runOnUnavailable` und der Reconciler beenden den
Stream nicht mehr sofort, sondern setzen `live_streams.offline_since`
(`LIVE_RECONNECT_GRACE_MS` = 30 s). Kommt der Publisher zurück, läuft derselbe
Stream weiter (gleiches `startedAt`, keine neue Benachrichtigung). Erst danach
endet er — `endedAt` ist der Zeitpunkt des Abbruchs, das VOD fügt alle
Aufnahme-Segmente seit `startedAt` zusammen (eines je Verbindung). Vor dem
Beenden fragt der Server die Control-API: Ein verpasster `runOnAvailable`-Hook
darf keinen laufenden Stream beenden. Während der Frist liefern
`PublicLiveStream`/`StudioLiveStream` `reconnecting: true`; der Player zeigt
„geht gleich weiter" und verbindet selbst neu (auch nach einem Abbruch ohne
Serversignal, gestaffelt, erst nach mehreren Versuchen der Fehlerschirm).

**Bewusst beenden** geht weiter sofort: `POST /api/v1/live/studio/:channelId/end`
(Studio „Stream beenden", Browser- und App-Senden rufen es nach dem Auflegen
auf; für OBS gibt es im Dashboard „Stream jetzt beenden"). Admin-Kill und
Kanalsperre beenden ebenfalls ohne Frist.

**Sauberes Ende von OBS erkennen.** „Streaming beenden" in OBS meldet sich
beim Server ab (RTMP `FCUnpublish`/`deleteStream`, WHIP `DELETE`), ein Abbruch
nicht. Das offizielle MediaMTX reicht den Unterschied an keinen Hook weiter;
das 3DNS-Build setzt dafür `MTX_UNAVAILABLE_REASON` in `runOnUnavailable`
(`unpublished` | `replaced` | `disconnected` | `closed`), die Hook-Zeile gibt
ihn als `reason=` samt `source=$MTX_SOURCE_ID` weiter
(`streamUnavailableByHandle` in `services/liveStreams.ts`):

- `unpublished` **mit Stream-Key** → sofort Ende, keine 30 s „kurz unterbrochen".
  Ob Key oder Ticket, merkt sich der Auth-Hook je Publisher-Session
  (`services/livePublishers.ts`, Valkey). Mit Ticket (Studio im Browser, App)
  bleibt es bei der Frist: Diese Clients schicken das WHIP-`DELETE` auch beim
  Neuverbinden, ihr bewusstes Ende melden sie selbst über `/end`.
- `replaced` (ein neuer Publisher hat übernommen) → nichts; vorher konnte der
  Hook nach dem `ready` des neuen ankommen und den laufenden Stream 30 s als
  unterbrochen zeigen.
- sonst, oder ohne `reason` (offizielles MediaMTX) → Gnadenfrist wie oben.

Steht beim Abmelden schon ein NEUER Publisher im Pfad (OBS gestoppt und gleich
wieder gestartet, Hook kam zu spät), läuft der Stream weiter.

**Warum nicht `alwaysAvailable`?** MediaMTX kann Zuschauer über Lücken hinweg
verbunden halten (Offline-Segment). Gemessen: Dafür müssen die Spuren VORAB
feststehen, und ein Publisher mit abweichenden Parametern wird abgewiesen
(„MPEG-4 audio configuration does not match … channelCount=2, but stream
expects … channelCount=1"). Schon Mono → Stereo in OBS oder der Wechsel von
OBS (AAC) zum Browser (Opus) sperrte den Streamer aus. Einschalten an einem
laufenden Pfad trennt außerdem den Publisher. Gnadenfrist + Selbstheilung des
Players erreichen dasselbe ohne diese Falle.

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
zwangsweise Beenden („Beenden" → MediaMTX-Publisher wird gekickt, Stream endet
sofort). Eine **Kanalsperre** beendet einen laufenden Stream ebenso — MediaMTX
prüft Publish und Wiedergabe nur beim Verbindungsaufbau, ohne das liefe er weiter.

## Ohne Docker/Valkey

Für einen schnellen lokalen Test reichen `pnpm dev` + `mediamtx infra/mediamtx/mediamtx.yml`
— **Valkey ist nicht zwingend**: OBS-Publishing (Key), Browser-Publishing
(In-Memory-Ticket-Fallback), Live-Status (`runOnAvailable`-Hook), Zuschauerzahlen
(Control-API) und der Chat (lokaler Fan-out) funktionieren auch ohne Valkey. Nur der
15-s-Reconciler-Backstop und der Multi-Instanz-Chat-Fan-out brauchen Valkey/BullMQ.

## Ports (MediaMTX-Defaults)

| Dienst      | Port                  |
| ----------- | --------------------- |
| RTMP        | 1935                  |
| HLS         | 8888                  |
| WebRTC      | 8889 (+ 8189/udp ICE) |
| MoQ         | 8892                  |
| Control API | 9997                  |

## Produktion hinter Reverse-Proxy (NGINX oder Caddy)

Vorlagen — beide funktional identisch, eine Subdomain (z. B.
`live.example.org`) bedient WHIP/WHEP **und** HLS, geroutet nach URL-Muster
(`…/whip|whep` → :8889, Rest → :8888):

- NGINX: [`infra/mediamtx/nginx-live.conf.example`](../infra/mediamtx/nginx-live.conf.example)
- Caddy: [`infra/mediamtx/Caddyfile-live.example`](../infra/mediamtx/Caddyfile-live.example)
  — TLS holt Caddy automatisch (Let's Encrypt); vorhandene Zertifikate gehen
  über die `tls`-Direktive (in der Vorlage vorbereitet). Wer den Docker-Stack
  (`docker-compose.prod.yml`) nutzt, hängt den Block einfach an
  `deploy/Caddyfile` an (ein Caddy für beide Domains).

Kurzfassung:

1. Vorlage kopieren, `live.example.org` ersetzen (NGINX: zusätzlich
   TLS-Pfade eintragen und vHost aktivieren).
2. Firewall: **UDP 8189** freigeben (WebRTC-Media läuft per ICE direkt zu
   MediaMTX, nicht über den Proxy) und in `mediamtx.yml`
   `webrtcAdditionalHosts: [live.example.org]` setzen.
3. RTMP: Port 1935 direkt freigeben **oder** TCP-Passthrough (NGINX:
   `stream {}`-Modul; ohne NGINX und ohne Caddy-Custom-Build: nftables-DNAT
   oder systemd-socket-proxyd — fertige Beispiele in der Caddy-Vorlage;
   Caddy-layer4 ginge auch, steckt aber nicht im Standard-Binary).
4. Admin-Einstellungen: WebRTC-Basis + HLS-Basis = `https://live.example.org`,
   RTMP-Ingest `rtmp://live.example.org:1935`, Control-API bleibt intern
   (`http://127.0.0.1:9997` — niemals ungeschützt exponieren).
5. MoQ (optional) kann über keinen der beiden laufen (WebTransport/QUIC) —
   Port 8892 über TCP **und** UDP direkt freigeben.

CORS setzt MediaMTX selbst — im Proxy keine eigenen CORS-Header ergänzen
(sonst kommen sie doppelt an und der Browser blockt).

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

## Zugriffsschutz je Stream

Zusätzlich zur Kanal-Sichtbarkeit (`channels.audience`) hat **jeder Stream**
eine eigene Stufe (`live_streams.access`). Sie kann den Kanal nur
**verschärfen, nie lockern** — ein privater Kanal bleibt privat, auch bei
`inherit`.

| Stufe        | Wer darf zusehen                                             |
| ------------ | ------------------------------------------------------------ |
| `inherit`    | allein die Kanal-Sichtbarkeit entscheidet (Werkseinstellung) |
| `registered` | nur angemeldete Nutzer                                       |
| `circle`     | nur `live_stream_audience_members`                           |
| `password`   | jeder mit dem Stream-Passwort (auch Gäste)                   |

Der Live-Kreis ist bewusst eine **eigene Liste je Stream**, nicht die des
Kanals: ein öffentlicher Kanal soll einzelne Streams an einen geschlossenen
Kreis senden können, ohne den ganzen Kanal einzuschränken.

Kanalverwalter (Inhaber/Bearbeiter/Admin) umgehen jede Stufe.

### Durchsetzung: das Wiedergabe-Ticket

Die Wiedergabe läuft **direkt gegen MediaMTX** — unser Server sieht diese
Anfragen nie. Der einzige Riegel ist MediaMTXs Auth-Hook. Deshalb:

1. `GET /api/v1/live/:handle` stellt für Berechtigte ein signiertes Ticket aus
   (`lib/livePlaybackToken.ts`, HMAC über Pfad + Zuschauer + Ablauf).
2. Der Player hängt es als `Authorization: Bearer …` an den WHEP-POST bzw. über
   hls.js' `xhrSetup` an die HLS-Anfragen (MoQ: im Handshake).
3. MediaMTX reicht es im Feld `token` an `/internal/mediamtx/auth/:secret`
   weiter; `authorizeRead` prüft Signatur und danach die aktuelle Berechtigung.

**Offene Streams brauchen kein Ticket** — sonst könnte kein externer Player
(VLC, ffmpeg, eingebettete Instanz) einen öffentlichen Stream mehr abspielen.

Wie beim Medien-Token trägt das Ticket **Identität, nicht Erlaubnis**: Die
Berechtigung wird beim Aufbau neu gegen die DB geprüft (15 s gecacht). Im
Passwort-Modus gibt es keinen Nutzer zum Nachprüfen — dort fließt der
Passwort-Hash in die Signatur ein.

**Laufende Wiedergaben widerrufen** (`services/liveRevocation.ts`): MediaMTX
fragt den Hook nur beim AUFBAU einer Session — WHEP und MoQ schon immer, HLS
seit 1.18 einmal je Session statt je Segment. Ohne Gegenmaßnahme schaute ein aus
dem Kreis Entfernter, ein Gast nach dem Passwortwechsel oder ein gesperrtes
Konto einfach weiter. Deshalb merkt sich der Hook zu jeder Session eines
geschützten Streams, wer sie geöffnet hat (`id` im Payload = Session-ID der
Control-API → Valkey `live:reader:<id>`, 24 h, mit Fingerabdruck des
Passwort-Stands). Bei jeder Zugriffsänderung — Modus/Passwort, Stream-Kreis,
Kanal-Sichtbarkeit, Kanal-Kreis, Kontosperre, Kontolöschung — prüft
`revokeLiveReaders` jeden Leser des Pfads gegen die aktuelle Regel und trennt
NUR, wer nicht mehr darf oder unbekannt ist. Pauschal alle zu trennen kostete
jeden Berechtigten einen Aussetzer (ein getrennter WHEP-Player merkt es erst
nach ~8 s). Ein getrennter Player verbindet neu, bekommt 401 und zeigt nach dem
nächsten Status-Poll den Schloss-Schirm.

Gäste schalten über `POST /api/v1/live/:handle/unlock` frei (10 Versuche/Minute)
und bewahren das Ticket im `sessionStorage` auf, damit ein Neuladen nicht erneut
nach dem Passwort fragt.

Gesperrte Streams liefern **keine** `whepUrl`/`hlsUrl` und kein Vorschaubild —
eine URL im Antwort-Body wäre bereits der halbe Zugang. Passwortgeschützte
Streams bleiben im Live-Feed sichtbar (mit Schloss-Symbol); `registered` und
`circle` verschwinden für Unberechtigte ganz.

**Grenze:** Natives HLS (iOS-Safari) und die MoQ-Browserseite kennen keinen
Header-Hook — geschützte Streams brauchen dort hls.js bzw. WHEP.

## Einbetten auf fremden Seiten

`/embed/live/@handle` ist der Live-Player ohne Seite drumherum — zum Einbinden
per `<iframe>` in Blogs, Vereinsseiten oder Foren:

```html
<iframe
  width="560"
  height="315"
  src="https://instanz.example/embed/live/@kanal"
  frameborder="0"
  allow="autoplay; fullscreen; picture-in-picture"
  allowfullscreen
></iframe>
```

- **Code holen:** Live-Seite → Teilen → „Einbetten" (mit Schalter
  „Automatisch starten").
- **`?autoplay=0`** verbindet erst auf Klick. Jede automatisch aufgebaute
  Verbindung ist eine WHEP-Session bei MediaMTX und zählt als Zuschauer — auch
  auf einer Seite, die niemand bis zum Player herunterscrollt. Standard ist
  Autostart (stumm, wie jede Autoplay-Richtlinie es verlangt).
- Das Embed zieht den Status selbst nach (live alle 5 s, offline alle 20 s,
  in unsichtbaren Tabs gar nicht): Ein Embed, das offline geladen wurde,
  springt an, sobald der Kanal live geht.
- Kanal und Titel stehen oben im Bild und führen in einem neuen Tab auf die
  Live-Seite; unten rechts „Auf ‹Instanz› ansehen". Der Chat ist bewusst nicht
  Teil des Embeds — im fremden Rahmen reist das Session-Cookie nicht mit, man
  könnte also nur mitlesen.
- **oEmbed:** `/api/v1/oembed?url=https://instanz.example/live/@kanal` liefert
  eine `video`-Karte mit dem iframe (60 s cachebar, Vorschaubild = Standbild
  bzw. Kanal-Avatar). Die Live-Seite verlinkt das per Discovery-`<link>`;
  solange gesendet wird, trägt sie zusätzlich `og:video`/`twitter:player`.

**Nur offene Streams sind einbettbar** (`PublicLiveStream.embeddable` =
öffentlicher Kanal UND `access = inherit` UND Kanal nicht gesperrt). Die Regel hängt NICHT am
Betrachter: Auch wer selbst zusehen darf (Inhaber, Kreis-Mitglied), bekommt für
einen geschützten Stream kein Embed — sonst läge er sichtbar auf einer fremden
Seite. Passwort-Streams zeigen im Embed deshalb auch kein Passwortfeld; das
Passwort würde in einen fremden Rahmen getippt. Stattdessen ein Hinweis mit
Link auf die Live-Seite.

Header: `hooks.server.ts` lockert `frame-ancestors` für alles unter `/embed/`,
Caddy (`deploy/Caddyfile`) setzt dort kein `X-Frame-Options` — beides greift
für Video- und Live-Embed gleichermaßen. Wer hinter NGINX betreibt, muss
`/embed/` ebenso von `X-Frame-Options`/`frame-ancestors` ausnehmen.

## Mit-Streamer

Weitere Kanäle, mit denen gemeinsam gestreamt wird
(`live_stream_collaborators`, das Live-Pendant zu `video_collaborators`).
Einladung per `@handle` im Studio, sichtbar am Stream erst **nach der Zusage** —
sonst könnte sich jeder Stream den Namen eines fremden Kanals anheften. Eigene
Kanäle sagen automatisch zu.

## Multistreaming (Weiterleitung an YouTube, Twitch …)

Studio → Live-Dashboard → „Multistreaming": bis zu 5 Ziele je Kanal
(`live_stream_destinations`), Vorlagen für YouTube, Twitch, Kick, Facebook oder
ein eigener Server. Umgesetzt über MediaMTX' `forward` (`services/liveRestream.ts`):
Für einen Kanal mit Zielen legt der Server per Control-API eine eigene
Pfad-Konfiguration an (Name = Handle, nur `forward`). Gemessen: Anlegen,
`forward` ändern/leeren und Löschen trennen den laufenden Publisher NICHT —
Ziele lassen sich mitten im Stream zu- und abschalten.

- **Video wird nie umkodiert.** RTMP-Plattformen brauchen H.264 (WHIP-/OBS-
  Standard); H.265/AV1/VP8 aus Browser/App kommt dort nicht an.
- **Ton-Brücke Opus → AAC** (`lib/restreamBridge.ts`): RTMP-Plattformen nehmen
  nur AAC, aus Browser/App (WHIP/MoQ) kommt Opus. Hat die Quelle Opus und KEIN
  AAC, hängen die RTMP-Ziele nicht am Kanal, sondern an einer internen
  Pfad-Konfiguration `_restream/<handle>`: Deren `runOnInit` startet auf dem
  MediaMTX-Host ein ffmpeg (`-c:v copy -c:a aac`), das den Kanal über RTSP auf
  Loopback liest und das Ergebnis dorthin schreibt; ihr `forward` bedient die
  RTMP-Ziele (`record: false`, keine Live-Hooks). AAC-Quellen (OBS) laufen ohne
  Brücke — nichts wird zweimal kodiert; WHIP-/SRT-Ziele hängen immer direkt am
  Kanal. Solange die Tonspur unbekannt ist (Start, Gnadenfrist), werden
  RTMP-Ziele zurückgehalten — sonst bekäme Twitch ein paar Sekunden Opus; der
  `runOnAvailable`-Hook gleicht sofort ab, sobald MediaMTX die Spuren kennt.
  Beim Streamende verschwindet die Brücke (und mit ihr ffmpeg). ffmpeg meldet
  sich mit einem je Kanal aus `APP_SECRET` abgeleiteten Zugang (`mt-restream`)
  am Auth-Hook an: Lesen des Kanals, Schreiben von `_restream/<handle>` — RTSP
  fragt zuerst ohne an, das 401 ist gewollt. Niemand sonst darf an den internen
  Pfad; ein Widerruf trennt die Brücke nicht. Gemessen: WHIP H.264+Opus → Ziel
  H.264+AAC. Voraussetzungen: ffmpeg auf dem MediaMTX-Host (Docker-Image bringt
  es mit) und RTSP auf Loopback in der `mediamtx.yml` (`rtspAddress:
127.0.0.1:<port>`). Der Port steht nirgends in MeshTube: Der Befehl nutzt
  `$RTSP_PORT`, das MediaMTX selbst einsetzt — so trifft er immer die EIGENE
  Instanz, auch wenn auf dem Host eine zweite MediaMTX den Standardport belegt.
  Abschaltbar unter Admin → Einstellungen → „Opus-Ton für RTMP-Ziele nach AAC
  umwandeln" (`liveRestreamAudioBridge`, Standard an).
- **Schlüssel** stehen nie in der URL (Zugangsdaten/Fragment werden abgelehnt),
  sondern verschlüsselt (`encryptSecret`) im eigenen Feld; an MediaMTX gehen sie
  als RTMP-Fragment (`rtmp://host/app#key`), SRT-`streamid` bzw. WHIP-Bearer.
- **SSRF:** MediaMTX verbindet aus dem Netz der Instanz heraus — private
  Adressen sind in Produktion gesperrt.
- **Zustand** je Ziel (wartet/sendet/Fehler + `lastError`, Bitrate) aus
  `/v3/paths/forward-dests/list`, zugeordnet über `pos` (1-basiert, Reihenfolge
  der eingeschalteten Ziele).
- **Neustart von MediaMTX:** Per API angelegte Konfigurationen hält MediaMTX nur
  im Speicher; der 15-s-Reconciler (`reconcileRestreams`) legt sie neu an und
  räumt Konfigurationen ohne Ziele ab (`live_streams.restream_configured`).
- **Admin-Schalter** `liveRestreamEnabled` (Einstellungen → Livestreaming): Jede
  Weiterleitung kostet die volle Bitrate an Upload.
- Eigene Einstellungen in der `mediamtx.yml` gehören deshalb in `pathDefaults`,
  nicht unter `all_others` — die Kanal-Konfiguration erbt nur `pathDefaults`.
- API-Token haben keinen Zugriff (Default-Deny): Ein Token könnte den Stream
  sonst an ein eigenes Ziel umleiten.

## Paketverlust beim WHIP-Ingest: UDP-Puffer

MediaMTX registriert seit 1.21 RTX für eingehendes Video — verlorene Pakete vom
Publisher werden nachgefordert. Verwirft der SERVER Pakete, weil sein
UDP-Empfangspuffer bei Keyframe-Bursts überläuft, helfen größere Puffer
(`udpReadBufferSize`/`udpWriteBufferSize`, in `infra/mediamtx/mediamtx.yml`
vorbereitet). Liegt der Wert über `net.core.rmem_max`/`wmem_max` des Hosts,
**startet MediaMTX nicht** — erst den Host anheben (global, nicht je Container).

## Control-API

MediaMTX 1.21 hat die Listen umbenannt (`/v3/webrtc/sessions`, `/v3/hls/sessions`,
`/v3/rtmp/conns`, `/v3/moq/sessions` …). `lib/mediamtx.ts` fragt den neuen Namen
und fällt bei 404 auf den alten zurück. Gekickt wird je Verbindungstyp über den
passenden Endpunkt (`KICK_ENDPOINTS`, inkl. RTMPS/RTSPS/MoQ).

## MoQ (Media over QUIC)

Veröffentlichen **und** Zusehen laufen direkt im Browser (WebTransport +
WebCodecs, aktuell Chromium-basiert):

- Veröffentlichen: `https://<host>:8892/<kanal-handle>/publish`
  (Seite von MediaMTX selbst — im Browser öffnen, nicht in OBS eintragen)
- **Zusehen ist in den MeshTube-Player integriert**: `LivePlayer` startet mit
  WHEP (bewährt, überall) und versucht bei gesetzter `mediamtxMoqUrl` MoQ als
  zweiten Weg (vendorter Reader aus MediaMTX unter
  `apps/web/src/lib/moq/reader.js` — WebTransport + WebCodecs, rendert in ein
  Canvas, 8-s-Subscribe-Timeout), HLS bleibt letzte Rückfallebene. Browser
  ohne WebTransport/WebCodecs (Firefox, Safari) kennen ohnehin nur WHEP/HLS.
  Das Wiedergabe-Ticket geschützter Streams wandert als Bearer-Token in den
  MoQ-Handshake (PARAM_AUTH_TOKEN) — derselbe Auth-Hook wie bei WHEP/HLS.
- Native Clients: QUIC gegen `moqQUICAddress` (`:8893`)

Der vendorte Reader ist gegenüber dem MediaMTX-Original erweitert (close(),
mute()/setVolume() über GainNode, Fingerprint optional für CA-Zertifikate) —
bei einem MediaMTX-Update gegen `internal/servers/moq/reader.js` diffen.

Voraussetzungen:

- **HTTPS ist Pflicht** (WebTransport gibt es nicht über http).
- Port **8892 über TCP UND UDP** erreichbar: TCP liefert die Seite, UDP ist der
  WebTransport-Endpunkt. Fehlt UDP, lädt die Seite und die Übertragung startet
  nie — der häufigste Stolperstein hinter NAT/Docker.
- Zertifikat in `moqServerCert`/`moqServerKey` (`auto.crt`/`auto.key` erzeugt
  ein selbstsigniertes).
- Nicht über NGINX proxybar (QUIC) — Port direkt freigeben.
- Admin → Einstellungen → `mediamtxMoqUrl`: Basis-URL ohne Pfad, z. B.
  `https://stream.example:8892`. Leer = MoQ-Tab ausgeblendet.

In `infra/mediamtx/mediamtx.yml` ist der Block vorbereitet, aber
**auskommentiert**: ohne erreichbares 8892/UDP wirkt MoQ defekt, und das Studio
böte eine Adresse an, die nirgends hinführt.
