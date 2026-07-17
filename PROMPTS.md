# MeshTube — Prompt-Sammlung für den Aufbau

Dezentrale Videoplattform (YouTube-like, Design-Vorbild Odysee) mit Shorts,
ActivityPub-Föderation (PeerTube-kompatibel), OIDC-SSO + lokaler Anmeldung,
Transcoding-Runnern und Capacitor-App für Android/iOS.

**Vorgehen:** Die Prompts nacheinander an Claude Code geben (Phase 0 zuerst).
Jede Phase endet mit prüfbaren Akzeptanzkriterien — erst weitermachen, wenn die
erfüllt sind. Phase 0 legt eine `CLAUDE.md` an, damit spätere Prompts den
Architektur-Kontext nicht wiederholen müssen.

---

## Tech-Stack (Begründung)

| Bereich     | Wahl                                                               | Warum                                                                                                                                                                    |
| ----------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Backend     | Node.js 22 + TypeScript + **Fastify**                              | Schneller als Express, Schema-Validierung (JSON Schema/Zod), sauberes Plugin-System, aktiv gepflegt                                                                      |
| ORM         | **Drizzle ORM**                                                    | Unterstützt SQLite (via `@libsql/client`, N-API → kein node-gyp) UND PostgreSQL/MySQL mit demselben Schema-Code → späterer DB-Wechsel ist ein Treiber-Tausch + Migration |
| Queue       | **BullMQ + Valkey** (Docker, Redis-kompatibel)                     | Transcoding-Jobs, OIDC-Profil-Sync-Intervalle, Föderations-Delivery-Queue                                                                                                |
| Auth        | Eigene Session-Auth (HTTP-only Cookies) + `openid-client` für OIDC | Volle Kontrolle über „erster User = Admin" und Umschalten lokal/SSO                                                                                                      |
| Frontend    | **SvelteKit + Tailwind CSS**                                       | SSR für SEO (wichtig für Videoplattform), `adapter-static` erzeugt dieselbe Codebase als SPA für Capacitor                                                               |
| Player      | **Vidstack** (oder hls.js direkt)                                  | HLS-Wiedergabe, moderner Player, Theming                                                                                                                                 |
| Cropping    | **Cropper.js**                                                     | Avatar-/Banner-Zuschnitt direkt im Browser/App                                                                                                                           |
| Transcoding | Eigener Runner-Daemon (Node + FFMPEG)                              | Token-Registrierung, horizontal skalierbar, holt Jobs über die API                                                                                                       |
| Föderation  | ActivityPub mit PeerTube-Vokabular                                 | PeerTube-Kompatibilität = größtes Fediverse-Video-Netz                                                                                                                   |
| App         | **Capacitor 6**                                                    | Eine Web-Codebase für Android + iOS, native Plugins (Kamera, Share, Statusbar)                                                                                           |
| Monorepo    | pnpm workspaces                                                    | `apps/server`, `apps/web`, `apps/runner`, `apps/mobile`, `packages/shared`                                                                                               |

---

## Phase 0 — Projekt-Setup & Grundgerüst

```
Erstelle das Grundgerüst für „MeshTube", eine dezentrale Videoplattform
(YouTube-Alternative mit ActivityPub-Föderation, PeerTube-kompatibel).

Struktur: pnpm-Monorepo mit folgenden Workspaces:
- apps/server   → Fastify + TypeScript API-Server
- apps/web      → SvelteKit + Tailwind CSS Frontend
- apps/runner   → Transcoding-Runner (Node + TypeScript, nutzt FFMPEG)
- packages/shared → geteilte Typen, Zod-Schemas, API-Client

Anforderungen:
1. Node.js 22, TypeScript strict, ESLint + Prettier einheitlich konfiguriert.
2. apps/server: Fastify mit Plugin-Struktur (routes/, plugins/, services/),
   Drizzle ORM mit SQLite (@libsql/client). Das Drizzle-Schema so schreiben,
   dass ein späterer Wechsel auf PostgreSQL nur Treiber + Migration braucht
   (keine SQLite-only Features wie z. B. eigenwillige JSON-Tricks verwenden;
   Timestamps als Integer-Unix-ms, IDs als UUIDv7-Strings).
3. docker-compose.dev.yml im Root: Redis (für BullMQ). Die App selbst läuft
   erstmal lokal via pnpm dev (kein App-Container nötig), SQLite als Datei
   unter ./data/meshtube.db.
4. .env-Handling mit Validierung (Zod) beim Serverstart: PORT, DATABASE_URL,
   REDIS_URL, PUBLIC_BASE_URL, MEDIA_DIR (Ablage für Uploads/HLS).
5. Health-Endpoint GET /api/v1/healthz (prüft DB + Redis).
6. apps/web: SvelteKit-Skeleton mit Tailwind, Dark Mode als Default,
   Platzhalter-Layout (Topbar + Sidebar wie YouTube).
7. Lege eine CLAUDE.md im Root an, die Folgendes dokumentiert: Architektur,
   Workspace-Layout, Stack-Entscheidungen, Konventionen (API-Prefix /api/v1,
   Fehlerformat { error: { code, message } }, UUIDv7, Zod-Validierung an
   jeder Route-Grenze), Dev-Befehle (pnpm dev, pnpm db:migrate, docker compose
   -f docker-compose.dev.yml up -d) und die Roadmap-Phasen aus PROMPTS.md.
8. README.md mit Quickstart.

Akzeptanzkriterien:
- docker compose -f docker-compose.dev.yml up -d startet Redis.
- pnpm install && pnpm dev startet Server (Port 3000) und Web (Port 5173).
- GET /api/v1/healthz liefert { status: "ok", db: true, redis: true }.
- pnpm lint und pnpm build laufen fehlerfrei durch.
```

---

## Phase 1 — Datenmodell, lokale Anmeldung & OIDC-SSO

```
Implementiere Authentifizierung und das Kern-Datenmodell für MeshTube
(Kontext: CLAUDE.md lesen).

Datenmodell (Drizzle, Migrationen anlegen):
- users: id, email (unique), passwordHash (nullable — OIDC-User haben keins),
  displayName, avatarPath, role ('admin' | 'user'), authProvider
  ('local' | 'oidc'), oidcSubject (nullable, unique pro Issuer),
  oidcLastSyncAt, createdAt.
- sessions: id, userId, tokenHash, expiresAt, userAgent, createdAt.
- instance_settings: Key-Value-Tabelle für Admin-Einstellungen, u. a.:
  registrationMode ('open' | 'closed'), authLocalEnabled (bool),
  authOidcEnabled (bool), oidcIssuerUrl, oidcClientId, oidcClientSecret
  (verschlüsselt at rest mit einem APP_SECRET), oidcSyncIntervalMinutes
  (Default 60), instanceName, instanceDescription.

Lokale Anmeldung:
1. POST /api/v1/auth/register (email, password, displayName). Argon2id-Hash.
   DER ERSTE registrierte Nutzer bekommt automatisch role='admin' — atomar
   umsetzen (Transaktion/Unique-Mechanismus), damit zwei gleichzeitige
   Registrierungen nicht beide Admin werden.
2. POST /api/v1/auth/login → Session-Cookie (HTTP-only, SameSite=Lax,
   Secure in Prod), Sessions 30 Tage gültig, Sliding Expiration.
3. POST /api/v1/auth/logout, GET /api/v1/auth/me.
4. Rate-Limiting auf Login/Register (@fastify/rate-limit).

OIDC-SSO (openid-client v6):
5. Discovery über oidcIssuerUrl (…/.well-known/openid-configuration),
   Authorization Code Flow mit PKCE. Routen: GET /api/v1/auth/oidc/login
   (Redirect), GET /api/v1/auth/oidc/callback.
6. Beim ersten OIDC-Login: User anlegen (authProvider='oidc', oidcSubject
   aus dem sub-Claim). E-Mail-Kollision mit lokalem Konto → Fehler mit
   klarer Meldung (kein automatisches Account-Linking).
7. Avatar-Sync: picture-Claim beim Login herunterladen, als WebP unter
   MEDIA_DIR/avatars/ speichern, avatarPath setzen.
8. Periodischer Sync: BullMQ-Repeat-Job, der alle oidcSyncIntervalMinutes
   für OIDC-User displayName + Avatar vom Provider aktualisiert
   (UserInfo-Endpoint; Refresh-Token speichern falls der Provider
   offline_access unterstützt, sonst Sync nur bei Login + best effort
   dokumentieren).

Umschaltbarkeit:
9. authLocalEnabled / authOidcEnabled / registrationMode steuern, welche
   Login-/Registrierungswege aktiv sind (Server erzwingt das, Frontend
   blendet entsprechend aus). Schutz: Der Admin kann den Weg, über den er
   selbst eingeloggt ist, nicht deaktivieren, wenn danach kein Login-Weg
   mehr aktiv wäre.
10. GET /api/v1/instance/config (öffentlich): liefert instanceName sowie
    welche Auth-Methoden aktiv sind — das Frontend rendert die
    Login-Seite daraus.

Frontend:
11. Login-/Registrierungsseite (dynamisch je nach Config), „Mit SSO
    anmelden"-Button, Session-Handling in SvelteKit (Hooks), eingeloggter
    Zustand in der Topbar (Avatar-Menü mit Logout).

Akzeptanzkriterien:
- Erster registrierter User hat role='admin', zweiter role='user'.
- Login/Logout funktioniert, Session übersteht Server-Neustart (DB-Sessions).
- OIDC-Flow gegen einen Test-Provider (z. B. lokales Keycloak in
  docker-compose.dev.yml als optionales Profil ergänzen) funktioniert
  inkl. Avatar-Übernahme.
- Deaktiviert der Admin die lokale Anmeldung, verschwindet sie aus der UI
  und die API lehnt sie ab.
- Integrationstests (Vitest) für Register/Login/erste-User-ist-Admin.
```

---

## Phase 2 — Kanäle, Video-Upload, Tags, Sichtbarkeit, Bild-Cropping

```
Implementiere Kanäle und den Video-Upload für MeshTube (CLAUDE.md lesen).

Datenmodell:
- channels: id, userId (Owner), handle (unique, z. B. @dominic), name,
  description, avatarPath, bannerPath, isDefault (bool), createdAt.
  Bei der Registrierung (lokal UND OIDC) wird automatisch ein
  Default-Kanal aus dem displayName erzeugt. Nutzer können beliebig
  weitere Kanäle anlegen (Admin-konfigurierbares Limit, Default 5).
- videos: id, channelId, title, description, visibility
  ('public' | 'unlisted' | 'private'), status ('uploading' | 'queued' |
  'processing' | 'ready' | 'failed'), isShort (bool), durationSeconds,
  originalPath, thumbnailPath, publishedAt (nullable → geplante
  Veröffentlichung später möglich), createdAt.
- tags: id, name (unique, lowercase) + video_tags (n:m). Max. 10 Tags
  pro Video, Normalisierung (trim, lowercase, kein #-Prefix).

Upload:
1. Chunked/Resumable Upload über tus-Protokoll (@tus/server) unter
   /api/v1/upload — Videodateien sind groß, ein einfacher
   multipart-Upload reicht nicht. Max-Größe admin-konfigurierbar
   (Default 4 GB). Erlaubte Container: mp4, mkv, webm, mov.
2. Nach Abschluss: Video-Datensatz status='queued', BullMQ-Job
   „transcode" enqueuen (Runner kommt in Phase 3 — der Job bleibt bis
   dahin einfach liegen).
3. CRUD: Videos bearbeiten (Titel, Beschreibung, Tags, Sichtbarkeit,
   Thumbnail), löschen (entfernt auch Dateien), Kanal-CRUD.
4. Sichtbarkeit serverseitig erzwingen: private nur Owner, unlisted
   nur per Direktlink (nicht in Listen/Suche), public überall.

Bild-Cropping (Browser):
5. Avatar- und Banner-Upload für Kanäle UND User-Avatare mit Cropper.js:
   Client schneidet zu (Avatar 1:1, Banner 16:5), lädt das Ergebnis als
   Blob hoch. Server validiert erneut (sharp: Re-Encode als WebP,
   EXIF strippen, Maximalmaße) — niemals Client-Output blind speichern.

Frontend:
6. Upload-Seite: Drag & Drop, Fortschrittsbalken (tus), danach
   Metadaten-Formular (Titel, Beschreibung, Tag-Eingabe mit Chips,
   Sichtbarkeits-Auswahl, Kanal-Auswahl).
7. Kanalseite: Banner, Avatar, Handle, Video-Grid mit Tabs
   („Videos", „Shorts", „Über").
8. „Meine Videos"-Studio-Ansicht: Tabelle mit Status, Sichtbarkeit,
   Bearbeiten/Löschen.

Akzeptanzkriterien:
- Neuer User hat automatisch einen Default-Kanal.
- 2-GB-Datei lässt sich hochladen, Abbruch + Fortsetzen (tus) funktioniert.
- Privates Video ist für andere User/anonym per API und UI unzugänglich
  (403/404), unlisted taucht in keiner Liste auf, ist aber per Link abrufbar.
- Avatar-Crop im Browser → gespeichertes Bild ist WebP in Zielauflösung.
- Tests für Sichtbarkeitsregeln und Kanal-Limit.
```

---

## Phase 3 — Transcoding-Runner (Token-Registrierung, FFMPEG, HLS)

```
Implementiere das Transcoding-System für MeshTube (CLAUDE.md lesen).
Architektur: Separate Runner-Prozesse (apps/runner) registrieren sich mit
einem Token beim Server und holen sich Jobs — wie GitLab-Runner.

Server-Seite:
- runners: id, name, tokenHash, lastSeenAt, status ('online' | 'offline'),
  currentJobId, createdAt.
- Admin-API: Registrierungs-Token erzeugen (einmalig anzeigen, nur Hash
  speichern), Runner auflisten/entfernen.
- Runner-API (eigener Auth-Guard über Runner-Token, Prefix
  /api/v1/runner): register, Heartbeat (alle 15 s), Job claimen
  (atomar — zwei Runner dürfen nie denselben Job bekommen), Fortschritt
  melden (Prozent), Ergebnis abliefern, Fehler melden (Job → 'failed',
  max. 2 Retries).
- Dateiübertragung: Runner lädt das Original über einen signierten,
  kurzlebigen Download-Link; Ergebnis-Dateien lädt er per HTTP-Upload
  zurück (funktioniert damit auch auf entfernten Maschinen, nicht nur
  bei geteiltem Dateisystem).

Runner (apps/runner):
1. Konfiguration über env: SERVER_URL, RUNNER_TOKEN, WORK_DIR,
   CONCURRENCY (Default 1). Prüft beim Start, dass ffmpeg + ffprobe
   verfügbar sind, und loggt deren Version.
2. Pipeline pro Job:
   a. ffprobe: Dauer, Auflösung, Rotation, Audio-Streams auslesen.
   b. Shorts-Erkennung: Dauer ≤ 60 s UND Hochformat (Höhe > Breite nach
      Rotation) → isShort=true zurückmelden.
   c. HLS-Transcoding (h264 + aac, CRF-basiert): Ladder 1080p/720p/480p/
      360p — nur Stufen ≤ Quellauflösung. Master-Playlist + eine
      Variant-Playlist je Stufe, Segmentlänge 4 s.
   d. Thumbnails: 3 Kandidaten (bei 10 %, 33 %, 66 % der Dauer) als WebP;
      zusätzlich ein animiertes Preview (kurzes WebP) für Hover.
   e. Upload der Ergebnisse, Server setzt status='ready',
      durationSeconds, isShort, thumbnailPath (Kandidat 1 als Default,
      Owner kann in der Studio-Ansicht wechseln oder eigenes hochladen).
3. Sauberes Verhalten: SIGTERM → laufenden Job zu Ende bringen oder
   zurückgeben; WORK_DIR nach jedem Job aufräumen; ffmpeg-Fortschritt
   (-progress pipe) → Prozent an Server.
4. Dockerfile für den Runner (Image enthält ffmpeg), Beispiel-Service in
   docker-compose.dev.yml (Profil „runner").

Frontend:
5. Studio-Ansicht zeigt Live-Status (queued/processing X %/ready/failed —
   Polling reicht).
6. Admin-Bereich: Runner-Liste mit Online-Status, Token-Erzeugung.

Akzeptanzkriterien:
- Upload aus Phase 2 wird automatisch verarbeitet: Video ist danach als
  HLS abspielbar (Master-Playlist mit mehreren Qualitäten bei
  ausreichender Quellauflösung).
- Hochformat-Video ≤ 60 s bekommt isShort=true.
- Runner-Kill mitten im Job → Job wird nach Timeout erneut vergeben.
- Falscher/widerrufener Token → 401.
```

---

## Phase 4 — Web-Frontend: Design, Feed, Player, Suche

```
Baue das Web-Frontend von MeshTube aus (CLAUDE.md lesen). Design-Ziel:
moderne Mischung aus YouTube (Layout, Informationsdichte) und Odysee
(dunkle, elegante Optik) — aber aufgeräumter als Odysee. Dark Mode ist
Default, Light Mode umschaltbar (Persistenz in localStorage + Cookie
für SSR-flashfreies Rendering).

Design-System:
1. Tailwind-Theme mit CSS-Custom-Properties (Farben für beide Modi),
   eine Akzentfarbe, konsistente Radii/Spacing, Inter als Font.
   Wiederverwendbare Komponenten: Button, Input, Dropdown, Modal, Toast,
   Tabs, Avatar, Skeleton-Loader.
2. Layout wie YouTube: fixe Topbar (Logo, zentrale Suche, Upload-Button,
   Avatar-Menü), einklappbare Sidebar (Start, Shorts, Abos später,
   Verlauf später), responsiv bis Mobile (Bottom-Navigation auf kleinen
   Screens: Start, Shorts, Upload, Profil).

Seiten:
3. Startseite: responsives Video-Grid (Thumbnail 16:9, Dauer-Badge,
   animiertes Hover-Preview, Kanal-Avatar, Titel, Views • Alter),
   Infinite Scroll, Skeleton-Loading. Sortierung: Neueste; Sektion
   „Shorts" als horizontale Reihe eingebettet.
4. Watch-Seite (/watch/[id]): Vidstack-Player mit HLS,
   Qualitäts-/Geschwindigkeitswahl, Tastatur-Shortcuts (Space, ←/→,
   F, M), Theater-Modus. Darunter Titel, Kanal-Zeile mit
   Abonnieren-Button (Platzhalter bis Phase 6+), aufklappbare
   Beschreibung, klickbare Tags. Rechts „Weitere Videos".
   View-Zählung: serverseitig, frühestens nach 10 s Wiedergabe,
   dedupliziert pro Session.
5. Suche: Volltext über Titel/Beschreibung/Tags/Kanalname (SQLite FTS5 —
   hinter einem Interface kapseln, damit später PostgreSQL-FTS
   einsetzbar ist), Suchseite mit Filtern (Datum, Dauer, Typ
   Video/Short), Tag-Seiten (/tag/[name]).
6. Kanalseite aus Phase 2 aufs Design-System heben.
7. SEO: OpenGraph + oEmbed für Watch-Seiten (SSR), Sitemap für
   öffentliche Videos.

Akzeptanzkriterien:
- Lighthouse (Desktop) auf Start- und Watch-Seite: Performance ≥ 90.
- Voll responsiv: 360-px-Viewport bis Desktop ohne Layout-Brüche.
- Dark/Light-Umschaltung ohne Flash of Wrong Theme (SSR-Cookie).
- Player spielt HLS mit Qualitätswahl; Shortcuts funktionieren.
- Suche findet Videos nach Titel und Tag; private/unlisted tauchen
  nicht auf.
```

---

## Phase 5 — Shorts-Feed (TikTok-Style)

```
Implementiere den Shorts-Bereich von MeshTube (CLAUDE.md lesen) —
vertikaler Swipe-Feed wie TikTok/YouTube Shorts.

1. Route /shorts (und /shorts/[id] als Deep-Link): Vollbild-Feed mit
   vertikalem Snap-Scrolling (CSS scroll-snap), ein Short pro Viewport.
   Autoplay des sichtbaren Videos (IntersectionObserver), Nachbarn
   pausieren; das nächste Video wird vorgeladen (Preload der ersten
   HLS-Segmente).
2. Start stumm (Autoplay-Policies), Mute-Toggle merken; Tap = Pause,
   Doppel-Tap = Like-Platzhalter (Animation, Persistenz später).
3. Overlay: Kanal-Avatar + Handle, Titel, Tags; rechts vertikale
   Aktionsleiste (Like-Platzhalter, Teilen via Web Share API, Link zum
   Video). Fortschrittsbalken unten, Loop am Ende.
4. Feed-API: GET /api/v1/shorts/feed (Cursor-Pagination, nur
   isShort=true + public + ready). Reihenfolge: neueste zuerst,
   leicht randomisiert (Seed pro Session, damit Nachladen konsistent
   bleibt).
5. Desktop-Variante: zentrierte Hochformat-Spalte, Navigation auch mit
   ↑/↓ und Mausrad, dezenter abgedunkelter Hintergrund.
6. Einstieg: Sidebar-/Bottom-Nav-Eintrag „Shorts", Shorts-Reihe auf der
   Startseite verlinkt in den Feed (startet beim angeklickten Short).

Akzeptanzkriterien:
- Flüssiges Snap-Swiping auf einem echten Android-Gerät (Chrome),
  Autoplay/Pause exakt beim Wechsel.
- Deep-Link auf einen Short lädt den Feed ab genau diesem Short.
- Kein Doppel-Audio (nie zwei Videos gleichzeitig hörbar).
- Nicht-Shorts erscheinen nie im Feed.
```

---

## Phase 6 — Admin-Panel & Instanz-Verwaltung

```
Baue das Admin-Panel für MeshTube (CLAUDE.md lesen). Zugriff nur für
role='admin' (Server erzwingt, UI unter /admin).

1. Instanz-Einstellungen: Name, Beschreibung, Registrierungsmodus
   (offen/geschlossen), Upload-Limit, Kanal-Limit pro User.
2. Auth-Verwaltung: lokale Anmeldung an/aus, OIDC an/aus samt
   Konfiguration (Issuer, Client-ID/Secret, Sync-Intervall) mit
   „Verbindung testen"-Button (führt Discovery aus und zeigt das
   Ergebnis). Schutzregel aus Phase 1 beachten (nie alle Login-Wege
   gleichzeitig abschaltbar).
3. Nutzerverwaltung: Liste mit Suche, Rolle ändern (Admin/User),
   Nutzer sperren (Sessions invalidieren, Login blockiert, Videos
   bleiben aber unsichtbar geschaltet), löschen.
4. Video-/Inhaltsübersicht: alle Videos mit Filter (Status,
   Sichtbarkeit, Kanal), Admin kann Videos entfernen.
5. Runner-Verwaltung (aus Phase 3 hierher integrieren) + Job-Übersicht:
   Warteschlange, laufende und fehlgeschlagene Jobs mit Retry-Button.
6. Dashboard: Kennzahlen (Nutzer, Videos, Speicherverbrauch in
   MEDIA_DIR, Queue-Länge, Runner online).
7. Audit-Log: Admin-Aktionen (wer, was, wann) in einer Tabelle
   festhalten und im Panel anzeigen.

Akzeptanzkriterien:
- Nicht-Admin erhält auf alle /admin-Routen und Admin-APIs 403.
- Registrierung geschlossen → Registrieren-UI weg, API lehnt ab.
- OIDC-Einstellungen greifen ohne Server-Neustart.
- Gesperrter Nutzer fliegt sofort aus seiner Session.
```

---

## Phase 7 — ActivityPub-Föderation (PeerTube-kompatibel)

```
Implementiere ActivityPub-Föderation für MeshTube (CLAUDE.md lesen).
Ziel: MeshTube-Instanzen föderieren untereinander UND mit PeerTube —
PeerTube-Nutzer können MeshTube-Kanäle abonnieren und Videos sehen,
MeshTube-Nutzer können PeerTube-Kanäle abonnieren. Orientiere dich am
dokumentierten ActivityPub-Verhalten von PeerTube
(https://docs.joinpeertube.org/api/activitypub), inkl. dessen
Video-Objekt-Erweiterungen.

Grundlagen:
1. Actors: Jeder Kanal ist ein Actor (Group, wie bei PeerTube), jeder
   User ein Actor (Person). WebFinger (/.well-known/webfinger) für
   @handle@domain. Endpoints: Inbox, Outbox, Followers, Following;
   Shared Inbox.
2. HTTP Signatures (draft-cavage, RSA-SHA256) für signierte Zustellung
   und Verifikation eingehender Aktivitäten; Schlüsselpaar pro Actor.
3. Delivery-Queue über BullMQ: Retries mit Backoff, tote Instanzen
   temporär pausieren.

Funktionen:
4. Follow/Accept: Remote-Nutzer folgen MeshTube-Kanälen und umgekehrt.
   Abonnieren-Button aus Phase 4 wird funktional: lokale Abos + Abos
   von Remote-Kanälen (Suche nach @handle@domain oder URL). Neue
   Abo-Feed-Seite „Abos" (Videos aller abonnierten Kanäle).
5. Announce/Create Video: Bei Veröffentlichung eines public Videos
   erhalten Follower die Aktivität im PeerTube-kompatiblen Format
   (Video-Objekt mit Streaming-Playlist/HLS-URLs, Dauer, Tags,
   Thumbnail). unlisted/private werden NIE föderiert.
6. Eingehende Videos von gefolgten Remote-Kanälen: als remote_videos
   speichern (Metadaten + Remote-HLS-URL, kein Re-Hosting der Dateien),
   im Abo-Feed anzeigen, Wiedergabe direkt von der Remote-Instanz.
7. Update/Delete föderieren (Metadaten-Änderung, Video-Löschung,
   Actor-Update bei Kanal-Änderungen).
8. Admin-Föderationskontrolle: Instanz-Allowlist/Blocklist im
   Admin-Panel, Föderation global an/aus.
9. NodeInfo 2.0 (/.well-known/nodeinfo) mit software.name="meshtube".

Testaufbau:
10. Ergänze docker-compose.dev.yml um ein Profil „federation" mit einer
    PeerTube-Instanz zum lokalen Testen und dokumentiere in
    docs/federation-testing.md, wie man beide Instanzen verbindet
    (Hosts, HTTPS via lokalem Reverse-Proxy mit selbstsignierten
    Zertifikaten oder PEERTUBE_TRUST_PROXY-Setup).

Akzeptanzkriterien:
- WebFinger-Lookup eines MeshTube-Kanals funktioniert von PeerTube aus;
  PeerTube kann dem Kanal folgen und ein neu veröffentlichtes Video
  erscheint dort und ist abspielbar.
- MeshTube kann einem PeerTube-Kanal folgen; dessen neue Videos
  erscheinen im Abo-Feed und sind abspielbar.
- Eingehende Aktivitäten mit ungültiger HTTP-Signatur werden verworfen.
- Geblockte Instanz: keine Zustellung in beide Richtungen.
```

---

## Phase 8 — Capacitor-App (Android & iOS)

```
Baue die Mobile-App für MeshTube mit Capacitor 6 (CLAUDE.md lesen).
Eine Codebase: das SvelteKit-Frontend wird mit adapter-static als SPA
gebaut und in apps/mobile von Capacitor gewrappt. Erstes Testziel ist
ein echtes Android-Gerät; iOS-Projekt mit anlegen (Build später auf Mac).

1. apps/mobile: Capacitor-Projekt (appId z. B. eu.dns3.meshtube),
   Build-Pipeline: pnpm --filter web build:app → Sync nach
   apps/mobile → npx cap sync. SvelteKit dafür SPA-fähig machen
   (adapter-static + Client-seitiges Datenladen dort, wo bisher
   nur SSR-load existiert).
2. Server-URL-Handling: Beim ersten Start fragt die App nach der
   Instanz-URL (Onboarding-Screen mit Erreichbarkeits-Check gegen
   /api/v1/healthz + /api/v1/instance/config), speichern in
   Capacitor Preferences, später in den Einstellungen änderbar —
   die App ist instanz-agnostisch, wie eine Fediverse-App.
3. Auth in der App: Session-Cookie-Flow prüfen; falls Cookies im
   Capacitor-WebView unzuverlässig sind, Bearer-Token-Variante der
   Session-API ergänzen (Token in Secure Storage). OIDC-Login über
   das System-Browser-Fenster (Capacitor Browser-Plugin) mit
   Deep-Link-Callback (App-Scheme meshtube://auth/callback).
4. Native Anpassungen: Statusbar/Safe-Areas, Splashscreen, App-Icon,
   Hardware-Back-Button (Android) navigiert zurück statt App zu
   schließen, Pull-to-Refresh in Feeds, Share-Plugin für Video-Links,
   Kamera/Galerie-Zugriff für Uploads und Avatar-Crop (Cropper.js
   funktioniert im WebView weiter).
5. Shorts-Feed auf Touch optimieren (Phase 5 testen, ggf. Gesten
   nachschärfen); Video-Upload aus der Galerie inkl. tus-Resume.
6. Doku docs/mobile.md: Debug-Build aufs Android-Gerät (adb,
   npx cap run android), Live-Reload-Setup gegen den Dev-Server im
   LAN, iOS-Schritte für später.

Akzeptanzkriterien:
- Debug-APK läuft auf dem Android-Testgerät: Login (lokal + OIDC),
  Browse, Video-Wiedergabe, Shorts-Swipe, Upload aus der Galerie.
- App überlebt Neustart mit gespeicherter Instanz + Session.
- Back-Button-Verhalten korrekt; keine abgeschnittenen Inhalte hinter
  Notch/Statusbar.
- npx cap sync ios läuft fehlerfrei (Build auf Mac später).
```

---

## Phase 9 — PostgreSQL-Migration & Produktionshärtung

```
Mach MeshTube produktionsreif (CLAUDE.md lesen).

PostgreSQL:
1. Drizzle-Schema auf PostgreSQL portieren: DATABASE_URL entscheidet
   über den Treiber (sqlite:// vs. postgres://), ein gemeinsames
   Schema-Modul, getrennte Migrationsordner. FTS-Interface aus Phase 4
   mit PostgreSQL-Volltextsuche (tsvector) implementieren.
2. Migrationsskript SQLite → PostgreSQL (Daten kopieren, Sequenzen/
   Indizes prüfen), dokumentiert in docs/migration.md.
3. docker-compose.prod.yml: App-Container (Multi-Stage-Dockerfile),
   PostgreSQL, Redis, Runner, Caddy als Reverse-Proxy (automatisches
   HTTPS); Volumes für MEDIA_DIR und DB; Healthchecks; Beispiel-.env.

Härtung:
4. Security-Pass: Security-Header (CSP, HSTS), CSRF-Schutz für
   Cookie-Auth, Rate-Limits auf allen Schreibrouten, Upload-Validierung
   (Magic Bytes, nicht nur Extension), signierte Media-URLs für
   private/unlisted Inhalte, Range-Request-Support fürs Media-Serving.
5. Betrieb: strukturierte Logs (pino), Graceful Shutdown überall,
   Backup-Doku (DB + MEDIA_DIR), einfache Metriken (/metrics,
   Prometheus-Format).
6. CI (GitHub Actions): Lint, Typecheck, Tests, Docker-Builds.

Akzeptanzkriterien:
- Identische Testsuite läuft grün gegen SQLite UND PostgreSQL (CI-Matrix).
- docker compose -f docker-compose.prod.yml up bringt die komplette
  Plattform inkl. HTTPS hoch.
- Migrationsskript überführt eine gefüllte Dev-SQLite-DB verlustfrei.
```

---

## Phase 10 — Livestreaming mit MediaMTX (WebRTC, RTMP, MoQ)

```
Implementiere Livestreaming für MeshTube auf Basis von MediaMTX
(CLAUDE.md lesen; MediaMTX-Doku: https://mediamtx.org/docs/, MoQ-Publish:
https://mediamtx.org/docs/publish/moq-clients).

Architektur:
1. MediaMTX als Container in docker-compose (dev + prod): Ingest über
   RTMP (z. B. OBS), WebRTC/WHIP (Browser-Publishing) und MoQ.
   Wiedergabe über WebRTC/WHEP (niedrige Latenz) mit HLS-Fallback.
2. Stream-Keys: Tabelle live_streams (id, channelId, streamKey (Hash),
   title, description, status 'offline'|'live', startedAt, endedAt).
   Jeder Kanal kann einen Stream-Key erzeugen/rotieren (Studio-UI).
3. Auth-Kopplung: MediaMTX authentifiziert Publisher über den
   HTTP-Auth-Hook (authMethod http → POST an
   /api/v1/internal/mediamtx/auth): validiert Stream-Key, mappt auf den
   Kanal, lehnt gesperrte Nutzer ab. Interne Route nur aus dem
   MediaMTX-Netz erreichbar (Shared Secret).
4. Status-Hooks: runOnReady/runOnNotReady → Stream live/offline setzen;
   Live-Badge am Kanal, Startseite bekommt eine „Live"-Sektion.
5. Watch-Live-Seite /live/@handle: WHEP-Player (WebRTC) mit
   HLS-Fallback, Zuschauerzähler (Polling), Titel/Beschreibung
   editierbar während des Streams.
6. Studio: „Live gehen"-Ansicht mit Stream-Key (einmalig anzeigen,
   Rotation), Ingest-URLs für RTMP/WHIP/MoQ, Vorschau, Status.
7. Admin: Livestreaming global an/aus, Streaming-Berechtigung
   (alle / nur bestimmte Nutzer), laufende Streams beenden (kill).
8. Optional (wenn machbar): Aufzeichnung als VOD — MediaMTX record →
   fertige Aufnahme als normales Video (Transcoding-Pipeline).

Akzeptanzkriterien:
- OBS kann per RTMP + Stream-Key publishen; der Stream ist auf
  /live/@handle im Browser mit < 2 s Latenz (WebRTC) sichtbar.
- Browser-Publishing über WHIP funktioniert (Kamera/Screen).
- MoQ-Publish gemäß MediaMTX-Doku dokumentiert und getestet.
- Falscher Stream-Key → MediaMTX lehnt die Verbindung ab.
- Live-Badge und Live-Sektion erscheinen nur bei aktivem Stream.
```

---

## Phase 11 — Livechat (Twitch-Style, mit Moderation)

```
Implementiere einen Livechat für MeshTube-Livestreams — Vorbild Twitch
(CLAUDE.md lesen). Voraussetzung: Phase 10 (Livestreams).

Backend:
1. WebSocket-Endpoint /api/v1/chat/:streamId (@fastify/websocket);
   Fan-out über Valkey Pub/Sub, damit mehrere Server-Instanzen möglich
   bleiben. Nachrichten persistieren (chat_messages: id, streamId,
   userId, text, createdAt, deletedAt, deletedBy) — beim Join die
   letzten 50 laden.
2. Moderation: Tabelle channel_moderators (channelId, userId) — der
   Kanal-Owner kann Mods ernennen/entfernen. Tabelle chat_restrictions
   (channelId, userId, type 'timeout'|'ban', expiresAt nullable,
   createdBy, reason): Timeout (1 min / 10 min / 1 h / 24 h) und
   permanenter Ban, kanalweit. Instanz-Admins können alles.
3. Mod-Aktionen über WebSocket + REST: Nachricht löschen (broadcast
   „message_deleted"), Timeout, Ban/Unban, Chat leeren. Serverseitig
   erzwungen: Gesperrte können nicht senden (Fehlermeldung mit
   Restdauer), Anonyme können nur lesen.
4. Schutz: Rate-Limit (min. 1 Nachricht/Sekunde, Burst 3), max. 500
   Zeichen, Slow-Mode pro Kanal einstellbar (0–120 s), identische
   Nachrichten-Spam-Erkennung (simpel).
5. Systemnachrichten: „X wurde vom Moderator entfernt", Join-Hinweis
   optional.

Frontend:
6. Chat-Panel rechts neben dem Live-Player (mobil: unter dem Player als
   Tab), Auto-Scroll mit „Neue Nachrichten"-Pill beim Hochscrollen,
   Badges: Streamer-Krone, Mod-Schwert, Admin; Farben pro Nutzer
   (deterministisch aus der User-ID).
7. Mod-Menü pro Nachricht (Hover/Long-Press): Löschen, Timeout-Presets,
   Ban — nur sichtbar für Owner/Mods/Admins. Mod-Verwaltung im Studio
   (Mods hinzufügen/entfernen per Handle).
8. Emote-Grundlage: Unicode-Emoji-Picker; eigene Instanz-Emotes als
   spätere Erweiterung vormerken.

Akzeptanzkriterien:
- Zwei Browser: Nachricht erscheint < 500 ms beim anderen.
- Timeout: Nutzer kann für die Dauer nicht senden (UI zeigt Countdown),
  danach automatisch wieder.
- Ban: dauerhaft blockiert, Unban durch Mod/Owner funktioniert.
- Gelöschte Nachrichten verschwinden live bei allen Clients.
- Mod darf moderieren, normaler Nutzer sieht keine Mod-Menüs und die
  API lehnt Mod-Aktionen ab (403).
- Chat übersteht Server-Neustart (Verlauf aus DB).
```

---

## Später / Backlog (bewusst nicht in den Phasen)

- Likes/Dislikes & Kommentare (lokal + föderiert via ActivityPub)
- Playlists & „Später ansehen", Wiedergabeverlauf
- Abonnement-Benachrichtigungen (Web Push / App Push)
- Mehrsprachigkeit (i18n), Untertitel/Captions (WebVTT)
- Empfehlung/Trending-Algorithmus
- Objektspeicher (S3) statt lokalem MEDIA_DIR
- Native Kotlin-App, falls Capacitor an Grenzen stößt (v. a. Player-Performance)
