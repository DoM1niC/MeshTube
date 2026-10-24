# MeshTube

[🇩🇪 Deutsch](README.md) · 🇬🇧 English

Decentralized video platform — a YouTube alternative with ActivityPub
federation (PeerTube-compatible), Shorts, livestreaming, a built-in studio
editor and transcoding via distributed runners.

## 🌐 Live instance

**[meshtube.eu](https://meshtube.eu)** — runs this codebase and is connected to
the Fediverse: videos from PeerTube instances show up right in the feed, with
comments, likes and views flowing both ways.

## 📱 Android App

Native app (Kotlin, Jetpack Compose, Material 3 / Material You) for phones,
tablets and Android TV, Android 9 and up. It is instance-agnostic: on first
launch you pick your instance. Updates arrive inside the app; an older install
(including the former web-based app) is replaced in place and stays signed in.

**[⬇️ Download meshtube-nightly.apk](https://git.3dns.eu/dom1nic/MeshTube/releases/download/nightly/meshtube-nightly.apk)**

## Screenshots

|                                                                                                                                     |                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Home** ![Home](docs/screenshots/start.webp)                                                                                       | **Watch** — player with chapters, comments & recommendations ![Watch](docs/screenshots/watch.webp)                               |
| **Shorts feed** ![Shorts](docs/screenshots/shorts.webp)                                                                             | **Livestream** with Twitch-style chat ![Livestream](docs/screenshots/livestream.webp)                                            |
| **Studio** — video overview ![Studio](docs/screenshots/studio.webp)                                                                 | **Studio editor** — trim videos + chapters ![Studio editor](docs/screenshots/studio-editor.webp)                                 |
| **Short from video** — pick a 9:16 crop ![Create short](docs/screenshots/studio-editor-short.webp)                                  | **Channel analytics** — views, watch time, time ranges ![Channel analytics](docs/screenshots/kanalanalysen.webp)                 |
| **Subscriptions** — local + federated channels ![Subscriptions](docs/screenshots/abos.webp)                                         | **Federated video** — comments, likes & views in sync with PeerTube ![Federated video](docs/screenshots/foederiertes-video.webp) |
| **Watch history** — by day, videos & shorts ![History](docs/screenshots/verlauf.webp)                                               | **Settings** — profile, API tokens, language ![Settings](docs/screenshots/einstellungen.webp)                                    |
| **Sensitive content** — per-user & per-category policies ![Sensitive content](docs/screenshots/einstellungen-sensible-inhalte.webp) |                                                                                                                                  |

**Android app**

|                                                                                                                     |                                                                                                  |                                                                                |                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| **Home** with mini player ![Home](docs/screenshots/app-start.webp)                                                  | **Filters** — for you, latest, subscriptions … ![Filters](docs/screenshots/app-start-chips.webp) | **Shorts** ![Shorts](docs/screenshots/app-shorts.webp)                         | **Watch** ![Watch](docs/screenshots/app-watch.webp)                                                 |
| **Subscriptions** — channels & shorts ![Subscriptions](docs/screenshots/app-abos.webp)                              | **You** — history, playlists, channels ![You](docs/screenshots/app-du.webp)                      | **Settings** ![Settings](docs/screenshots/app-einstellungen.webp)              | **Studio** — videos, storage, upload ![Studio](docs/screenshots/app-studio.webp)                    |
| **Studio analytics** — views, watch time ![Studio analytics](docs/screenshots/app-studio-statistik.webp)            | **Subscribers** — local + federated ![Subscribers](docs/screenshots/app-studio-abonnenten.webp)  | **Live dashboard** ![Live dashboard](docs/screenshots/app-live-dashboard.webp) | **Live dashboard** — on air ![Live dashboard on air](docs/screenshots/app-live-dashboard-live.webp) |
| **Go live** from the phone — zoom across all lenses, up to 1080p60 ![Go live](docs/screenshots/app-live-gehen.webp) | **Live chat** — whispers & reactions ![Live chat](docs/screenshots/app-live-chat.webp)           |                                                                                |                                                                                                     |

## Features

**Videos & Shorts**

- Resumable uploads (tus), HLS transcoding via external runners
  (quality ladder, stream-copy remux for compatible codecs, VAAPI hardware encoding)
- TikTok-style Shorts feed; classification by duration (admin-configurable)
  or fixed per video
- Chapters (player markers + seek tooltip), scheduled publishing,
  16:9 / 9:16 thumbnails, per-video download toggle

**Studio**

- YouTube-Studio-style video details with live processing progress
- Video editor: frame-accurate trimming via the runner, chapter editor
- "Create short": 9:16 clip from any segment of a video
- Channel management, channel editors, video collabs, comment management, analytics

**Import**

- Single videos and whole channels via yt-dlp (YouTube etc.), including
  channel sync and metadata/avatar/banner import

**Federation (ActivityPub, PeerTube-compatible)**

- Send & receive videos, outbox backfill, remote subscriptions via `name@domain`
- Views, likes/dislikes and comments stay in sync with the origin — both ways
- Chapter and sensitive-flag import, HTTP signatures, domain blocklist

**Engagement**

- Likes/dislikes, threaded comments, Twemoji, @mentions with instance-wide
  search (federated channels included) and notifications
- Playlists, watch history, "continue watching", personalized feeds

**Livestreaming & chat**

- MediaMTX: RTMP/OBS and in-browser publishing (WHIP), playback via
  WebRTC (WHEP) with HLS fallback, VOD recording through the runner
- Twitch-style chat: moderators, timeout/ban, slow mode, instance emotes

**Notifications**

- Bell + web push (VAPID); UnifiedPush/FCM in the app — togglable per category

**Sensitive content (NSFW)**

- Per-video flag (general / violent / sexually explicit)
- Policies hide · blur · warn · show — instance default plus per-user
  overrides, globally and per category

**Search & discovery**

- FTS5 full-text search with suggestions, categories, tag pages, top searches

**Accounts & administration**

- Local sign-in (e-mail or username) and OIDC SSO, roles including moderator
- Per-user storage quotas, admin panel with moderation, reports, runner
  management, emotes, instance settings and audit log

**Apps & UI**

- Native Android app (Kotlin, Compose, Material You, instance-agnostic, also
  Android TV) with miniplayer, picture-in-picture, background playback,
  background upload, Studio, going live from the phone (WebRTC), push
  (UnifiedPush/FCM) and in-app updates
- Mobile-first web, dark/light, in-app miniplayer, custom player (hls.js,
  stats overlay, chapter markers)

## Quickstart (development)

Requirements: Node.js ≥ 22, pnpm ≥ 9, Docker (Valkey), ffmpeg/ffprobe
(runner only; imports additionally need yt-dlp).

```bash
docker compose -f docker-compose.dev.yml up -d   # Valkey (Redis-compatible)
pnpm install
cp .env.example .env                             # optional, defaults work for dev
pnpm dev
```

- Web frontend: http://localhost:5173
- API: http://localhost:3000/api/v1/healthz

### Transcoding runners

Runners can live on any machine and connect via token (created in the admin
panel):

```bash
SERVER_URL=https://your-instance RUNNER_TOKEN=mtr_… pnpm --filter @meshtube/runner start
```

## Structure

| Path              | Contents                                             |
| ----------------- | ---------------------------------------------------- |
| `apps/server`     | Fastify API (TypeScript, Drizzle ORM, SQLite/libsql) |
| `apps/web`        | SvelteKit frontend (Svelte 5, Tailwind CSS 4)        |
| `apps/runner`     | Transcoding runner (ffmpeg, yt-dlp)                  |
| `apps/android`    | Android app (Kotlin, Jetpack Compose)                |
| `packages/shared` | Shared Zod schemas & types                           |

More docs: [Livestreaming](docs/livestreaming.md) ·
[Live chat](docs/livechat.md) · [Mobile app](docs/mobile.md)

## Donations

This project is built in my spare time and is — and will remain — open
source. If you like MeshTube and want to support its development, I'd be
happy about a small donation:

💛 **PayPal:** [paypal.me/dom1nic](https://paypal.me/dom1nic)

Thank you! 🙏

## Author & source

**DoM!niC** — source code: [git.3dns.eu/dom1nic/MeshTube](https://git.3dns.eu/dom1nic/MeshTube)

## License

[GNU Affero General Public License v3.0](LICENSE) — © 2026 DoM!niC

In short: you may use, modify and redistribute MeshTube freely. If you run a
modified version as a public service, you must make that version's source
available as well (§ 13). PeerTube and Mastodon use the same license.
