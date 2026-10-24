# MeshTube

🇩🇪 Deutsch · [🇬🇧 English](README.en.md)

Dezentrale Videoplattform — eine YouTube-Alternative mit ActivityPub-Föderation
(PeerTube-kompatibel), Shorts, Livestreaming, eigenem Studio-Editor und
Transcoding über verteilte Runner.

## 🌐 Live-Instanz

**[meshtube.eu](https://meshtube.eu)** — läuft mit dieser Codebasis und ist mit
dem Fediverse verbunden: Videos von PeerTube-Instanzen erscheinen dort direkt im
Feed, Kommentare, Likes und Views laufen in beide Richtungen.

## 📱 Android-App

Native App (Kotlin, Jetpack Compose, Material 3 / Material You) für Handy,
Tablet und Android TV, ab Android 9. Sie ist instanz-agnostisch: Beim ersten
Start wird die eigene Instanz gewählt. Updates kommen direkt in der App; eine
installierte ältere Version (auch die frühere Web-App) wird einfach ersetzt,
die Anmeldung bleibt.

**[⬇️ meshtube-nightly.apk herunterladen](https://git.3dns.eu/dom1nic/MeshTube/releases/download/nightly/meshtube-nightly.apk)**

## Screenshots

|                                                                                                                                     |                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| **Startseite** ![Startseite](docs/screenshots/start.webp)                                                                           | **Watch** — Player mit Kapiteln, Kommentaren & Empfehlungen ![Watch](docs/screenshots/watch.webp)                                      |
| **Shorts-Feed** ![Shorts](docs/screenshots/shorts.webp)                                                                             | **Livestream** mit Twitch-Style-Chat ![Livestream](docs/screenshots/livestream.webp)                                                   |
| **Studio** — Videoübersicht ![Studio](docs/screenshots/studio.webp)                                                                 | **Studio-Editor** — Video zuschneiden + Kapitel ![Studio-Editor](docs/screenshots/studio-editor.webp)                                  |
| **Short aus Video** — 9:16-Ausschnitt wählen ![Short erstellen](docs/screenshots/studio-editor-short.webp)                          | **Kanalanalysen** — Aufrufe, Wiedergabezeit, Zeiträume ![Kanalanalysen](docs/screenshots/kanalanalysen.webp)                           |
| **Abos** — lokale + föderierte Kanäle ![Abos](docs/screenshots/abos.webp)                                                           | **Föderiertes Video** — Kommentare, Likes & Views synchron mit PeerTube ![Föderiertes Video](docs/screenshots/foederiertes-video.webp) |
| **Wiedergabeverlauf** — nach Tagen, Videos & Shorts ![Verlauf](docs/screenshots/verlauf.webp)                                       | **Einstellungen** — Profil, API-Token, Sprache ![Einstellungen](docs/screenshots/einstellungen.webp)                                   |
| **Sensible Inhalte** — Richtlinien pro Nutzer & Kategorie ![Sensible Inhalte](docs/screenshots/einstellungen-sensible-inhalte.webp) |                                                                                                                                        |

**Android-App**

|                                                                                                                   |                                                                                               |                                                                                |                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| **Startseite** mit Miniplayer ![Startseite](docs/screenshots/app-start.webp)                                      | **Filter** — Für dich, Neueste, Abos … ![Filter](docs/screenshots/app-start-chips.webp)       | **Shorts** ![Shorts](docs/screenshots/app-shorts.webp)                         | **Watch** ![Watch](docs/screenshots/app-watch.webp)                                                    |
| **Abos** — Kanäle & Shorts ![Abos](docs/screenshots/app-abos.webp)                                                | **Du** — Verlauf, Playlists, Kanäle ![Du](docs/screenshots/app-du.webp)                       | **Einstellungen** ![Einstellungen](docs/screenshots/app-einstellungen.webp)    | **Studio** — Videos, Speicher, Upload ![Studio](docs/screenshots/app-studio.webp)                      |
| **Studio-Statistik** — Aufrufe, Wiedergabezeit ![Studio-Statistik](docs/screenshots/app-studio-statistik.webp)    | **Abonnenten** — lokal + föderiert ![Abonnenten](docs/screenshots/app-studio-abonnenten.webp) | **Live-Dashboard** ![Live-Dashboard](docs/screenshots/app-live-dashboard.webp) | **Live-Dashboard** — auf Sendung ![Live-Dashboard live](docs/screenshots/app-live-dashboard-live.webp) |
| **Live gehen** vom Handy — Zoom über alle Linsen, bis 1080p60 ![Live gehen](docs/screenshots/app-live-gehen.webp) | **Live-Chat** — Flüstern & Reaktionen ![Live-Chat](docs/screenshots/app-live-chat.webp)       |                                                                                |                                                                                                        |

## Features

**Videos & Shorts**

- Resumable-Upload (tus), HLS-Transcoding über externe Runner
  (Qualitäts-Ladder, Stream-Copy-Remux bei kompatiblen Codecs, VAAPI-Hardware-Encoding)
- Shorts-Feed im TikTok-Stil, automatische Einstufung über die Videodauer
  (im Admin konfigurierbar) oder feste Wahl pro Video
- Kapitel (Player-Marker + Seek-Tooltip), geplante Veröffentlichung,
  Thumbnails in 16:9 bzw. 9:16, Download-Freigabe pro Video
- Untertitel: WebVTT/SRT-Upload im Studio oder automatische Transkription per
  Whisper auf dem Runner (lokale CLI oder OpenAI-kompatibler HTTP-Server),
  Sprachauswahl im Player

**Studio**

- Videodetails im YouTube-Studio-Stil mit Live-Verarbeitungsfortschritt
- Video-Editor: Zuschneiden über den Runner (framegenau), Kapitel-Editor
- „Short erstellen": 9:16-Clip aus einem beliebigen Video-Ausschnitt
- Kanalverwaltung, Kanal-Bearbeiter, Video-Collabs, Kommentar-Verwaltung, Analytics

**Import**

- Einzelvideos und ganze Kanäle via yt-dlp (YouTube & Co.), inkl. Kanal-Sync
  und Übernahme von Metadaten, Avatar und Banner

**Föderation (ActivityPub, PeerTube-kompatibel)**

- Videos senden & empfangen, Outbox-Backfill, Remote-Abos per `name@domain`
- Views, Likes/Dislikes und Kommentare bidirektional mit der Origin synchron
- Kapitel- und Sensibel-Flag-Übernahme, HTTP-Signaturen, Domain-Blockliste

**Engagement**

- Likes/Dislikes, Kommentare mit Antworten, Twemoji, @Erwähnungen mit
  instanzweiter Suche (auch föderierte Kanäle) und Benachrichtigung
- Playlists, Wiedergabeverlauf, „Weiterschauen", personalisierte Feeds

**Livestreaming & Chat**

- MediaMTX: RTMP/OBS und Browser-Publishing (WHIP), Wiedergabe über
  WebRTC (WHEP) mit HLS-Fallback, VOD-Aufzeichnung über den Runner
- Twitch-Style-Chat: Moderatoren, Timeout/Ban, Slow-Mode, Instanz-Emotes

**Benachrichtigungen**

- Glocke + Web-Push (VAPID); in der App UnifiedPush oder FCM (Play-Store-Build)
  — pro Kategorie schaltbar, gelesene Meldungen schließen auch die Geräte-Notification

**Sensible Inhalte (NSFW)**

- Markierung pro Video (allgemein / gewalttätig / sexuell eindeutig)
- Richtlinien Verstecken · Verschwimmen · Warnung · Zeigen — Instanz-Standard
  plus Nutzer-Override global und je Kategorie

**Suche & Discovery**

- FTS5-Volltextsuche mit Vorschlägen, Kategorien, Tag-Seiten, Meistgesucht

**Konten & Administration**

- Lokale Anmeldung (E-Mail oder Nutzername) und OIDC-SSO, Rollen inkl. Moderator
- Speicher-Kontingente pro Nutzer, Admin-Panel mit Moderation, Meldungen,
  Runner-Verwaltung, Emotes, Instanz-Einstellungen und Audit-Log

**Apps & UI**

- Native Android-App (Kotlin, Compose, Material You, instanz-agnostisch, auch
  Android TV) mit Miniplayer, Bild-im-Bild, Hintergrundwiedergabe,
  Hintergrund-Upload, Studio, Live gehen vom Handy (WebRTC), Push
  (UnifiedPush/FCM) und Update in der App
- Mobile-First-Web, Dark/Light, In-App-Miniplayer, eigener Player (hls.js,
  Statistik-Overlay, Kapitel-Marker)

## Quickstart (Entwicklung)

Voraussetzungen: Node.js ≥ 22, pnpm ≥ 9, Docker (Valkey), ffmpeg/ffprobe
(nur für den Runner, für Importe zusätzlich yt-dlp).

```bash
docker compose -f docker-compose.dev.yml up -d   # Valkey (Redis-kompatibel)
pnpm install
cp .env.example .env                             # optional, Defaults passen für Dev
pnpm dev
```

- Web-Frontend: http://localhost:5173
- API: http://localhost:3000/api/v1/healthz

### Transcoding-Runner

Runner laufen auf beliebigen Maschinen und verbinden sich per Token
(Erzeugung im Admin-Panel):

```bash
SERVER_URL=https://deine-instanz RUNNER_TOKEN=mtr_… pnpm --filter @meshtube/runner start
```

## Struktur

| Pfad              | Inhalt                                               |
| ----------------- | ---------------------------------------------------- |
| `apps/server`     | Fastify-API (TypeScript, Drizzle ORM, SQLite/libsql) |
| `apps/web`        | SvelteKit-Frontend (Svelte 5, Tailwind CSS 4)        |
| `apps/runner`     | Transcoding-Runner (ffmpeg, yt-dlp)                  |
| `apps/android`    | Android-App (Kotlin, Jetpack Compose)                |
| `packages/shared` | Geteilte Zod-Schemas & Typen                         |

Weitere Doku: [Livestreaming](docs/livestreaming.md) ·
[Livechat](docs/livechat.md) · [Mobile-App](docs/mobile.md)

## Spenden

Das Projekt entsteht in der Freizeit und ist und bleibt Open Source. Wenn dir
MeshTube gefällt und du die Weiterentwicklung unterstützen magst, freue ich
mich über eine kleine Spende:

💛 **PayPal:** [paypal.me/dom1nic](https://paypal.me/dom1nic)

Danke! 🙏

## Autor & Quellen

**DoM!niC** — Quellcode: [git.3dns.eu/dom1nic/MeshTube](https://git.3dns.eu/dom1nic/MeshTube)

## Lizenz

[GNU Affero General Public License v3.0](LICENSE) — © 2026 DoM!niC

Kurz gefasst: MeshTube darf frei genutzt, verändert und weitergegeben werden.
Wer eine veränderte Fassung öffentlich als Dienst betreibt, muss deren Quellcode
ebenfalls zugänglich machen (§ 13). Dieselbe Lizenz nutzen PeerTube und Mastodon.
