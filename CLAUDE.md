# MeshTube — Projektkontext

Dezentrale Videoplattform (YouTube-Alternative): ActivityPub-Föderation (PeerTube-kompatibel),
Shorts (TikTok-Style), OIDC-SSO + lokale Anmeldung, Transcoding über Runner, native Android-App.
Die Roadmap mit allen Phasen-Prompts steht in `PROMPTS.md` — dort nachlesen, welche Phase dran ist.

## Architektur & Stack

- **Monorepo** (pnpm workspaces):
  - `apps/server` — Fastify 5 + TypeScript API, Drizzle ORM, BullMQ (ab Phase 1)
  - `apps/web` — SvelteKit 3 (Svelte 5 Runes) + Tailwind CSS 4, adapter-node
  - `apps/runner` — Transcoding-Runner (FFMPEG), registriert sich per Token (Phase 3)
  - `packages/shared` — Zod-Schemas + Typen, wird als TS-Quelle konsumiert (kein Build)
- **DB:** SQLite über `@libsql/client` (bewusst NICHT better-sqlite3 — libsql ist N-API-basiert,
  kein node-gyp nötig). Später PostgreSQL (Phase 9); deshalb keine SQLite-Spezialitäten im Schema.
  **libsql arbeitet synchron auf dem Haupt-Thread** — jede Anweisung hält den ganzen Server an
  (`src/db/index.ts`): WAL + `synchronous=NORMAL` auf JEDER Pool-Verbindung (beim Start einmal
  alle öffnen, `synchronous` gilt je Verbindung; vorher 2,7 ms je Schreibzugriff, jetzt 0,04),
  Busy-Timeout 5 s für fremde Sperren (Litestream), und eine Transaktions-Sperre im Prozess:
  Während einer Transaktion warten alle anderen Anweisungen asynchron — sonst scheiterte ein
  paralleler Schreibzugriff mit SQLITE_BUSY bzw. fröre mit Busy-Timeout den Server ein.
  In Transaktionen nur `tx` und nur DB-Schritte (kein fetch/sharp/Datei-I/O).
  Beim Herunterfahren `closeDatabase()` (Checkpoint — libsql schreibt den WAL sonst nicht zurück).
  **Jeder Fremdschlüssel bekommt einen Index** (`index(…).on(t.xId)` im Schema) —
  SQLite legt keinen an, die Fremdschlüssel sind aber aktiv: Ohne Index liest jede
  Kaskade und jede Suche nach der Spalte die ganze Tabelle (1 Mio. `watch_history`-
  Zeilen: 36 ms je gelöschtem Video statt 0,3 ms — ein Kanal mit 500 Videos hielt
  den Server ~18 s an). `tests/database.test.ts` prüft das für alle Tabellen.
  **Aufbewahrung** (`services/retention.ts`, stündlicher Job `retention`): Was sonst
  unbegrenzt wächst, räumt dort weg — abgelaufene Sitzungen und API-Token, Impressionen
  älter als 30 Tage (auch inaktiver Konten), gelesene Benachrichtigungen älter als 90 Tage,
  föderierte Videos älter als 90 Tage außer den neuesten 50 je Kanal (sonst holt sie der
  30-min-Abgleich im Kreis neu) und allem mit lokalem Bezug (Playlist, Reaktion, eigener
  Kommentar, Party), endgültig gescheiterte Videos/Shorts nach `failedVideoRetentionDays`
  (Admin → Einstellungen, Standard 2, 0 = nie; `services/failedVideos.ts`; Importe merken ihre Quell-URL in `import_skips`, sonst
  holte der Kanal-Sync sie wieder — er erkennt Bekanntes nur an `videos.imported_from`).
  In Portionen über den Primärschlüssel (kein `rowid` — PostgreSQL), nie im Minuten-Takt.
  **Listen serialisieren gebündelt**: `toPublicVideos(rows)` statt
  `Promise.all(rows.map(toPublicVideo))` — Kanäle, Tags, Mitwirkende je EINE
  Abfrage, die Gäste-Medienprüfung rechnet aus den geladenen Datensätzen
  (`primeVideoMediaAccess`). Startseite vorher 49–193 Abfragen/12–58 ms, jetzt 3.
  `tests/listQueries.test.ts` misst über `statementCount` (db/index.ts), dass die
  Anweisungen je Liste nicht mit der Zahl der Einträge wachsen.
  **Abfragepläne ohne Statistik** (kein `ANALYZE` — es kippte einzelne Seiten ins
  Gegenteil, Startseite 4 → 137 ms): SQLite hält einen Index mit mehr
  Gleichheitsspalten für selektiver. Gibt eine Liste, ein Kanal, ein Tag oder der
  Verlauf den Einstieg vor, stehen die breiten Feed-Bedingungen deshalb nur als
  FILTER da — `filterEq`/`filterIn` aus `lib/sqlFilter.ts` (`coalesce(x, x) = ?`,
  gleiche Bedeutung, auch in PostgreSQL, aber kein Index-Einstieg), in Feeds über
  `baseFeedConditions({ entry: 'feed' | 'list' | 'channels' })`. Sonst las der
  Planer über `videos_feed_*` den ganzen Katalog (Tag-Seite, Weiterschauen, Chips
  unter „Weitere Videos": 80–170 ms bei 100 000 Videos). Sortiert wird nach GENAU
  dem indizierten Ausdruck (`videos_feed_sort_idx` auf
  `coalesce(published_at, created_at)`); drizzle-kit zerlegt solche
  Ausdrucks-Indizes am Komma — die erzeugte Migration von Hand korrigieren (wie
  in 0081).
- **Valkey** (Redis-kompatibel, `valkey/valkey:latest`) via Docker (`docker-compose.dev.yml`),
  Anbindung mit ioredis; Env-Var heißt weiterhin `REDIS_URL`.
  **Alles in Valkey trägt `REDIS_PREFIX` (Default `meshtube`)** — BullMQ-Queues
  (`prefix`, NICHT ioredis' `keyPrefix`: BullMQ baut seine Lua-Schlüssel selbst),
  Zähl-/Ticket-Keys und Pub/Sub-Kanäle (`lib/redisKeys.ts`). Grund: Eine Valkey
  wird geteilt. Auf meshtube.eu lagen MeshTube, MeshPix und eine Mastodon-Instanz
  in derselben DB 0 — beide MeshTube-Apps hatten die Queue `ap-delivery`, also
  zog MeshPix' Worker unsere Jobs, fand in `job.data` seine Felder nicht und
  verwarf sie. Ergebnis: WOCHENLANG kam kein einziger Like und kein Kommentar
  bei einer fremden Instanz an — ohne eine einzige Fehlerzeile bei uns.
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
- **SvelteKit 3** (seit Okt. 2026): Konfiguration steht in `apps/web/vite.config.ts`
  (`sveltekit({ adapter, csp, … })`) — eine `svelte.config.js` gibt es nicht mehr.
  Importe als `#lib/…` MIT echter Endung (`#lib/api.ts`, `#lib/ui.svelte.ts`,
  `#lib/components/X.svelte`) über `imports` in `apps/web/package.json`; `$lib`
  existiert nicht mehr. Umgebungsvariablen des Web-Servers in `src/env.ts`
  (`defineEnvVars`, gelesen beim Start) → `$app/env/private`. `ORIGIN` kennt
  adapter-node 6 nicht mehr: Die Origin (CSRF-Check) ergibt sich aus
  `PROTOCOL_HEADER=x-forwarded-proto` + Host-Header des Reverse-Proxys — ohne
  `PROTOCOL_HEADER` nimmt er https an (E2E und HTTP-Setups brauchen es). `refreshAll`
  statt `invalidateAll`, `goto(…, { reset: false })` statt `noScroll`/`keepFocus`
  (die alten wirft der Dev-Server als Fehler, der Build ignoriert sie still — die
  Seite spränge dann nach oben).
  BEWUSST noch alt: `replaceState` und `export const snapshot` (beide nur
  „deprecated"). Der Ersatz `goto(url, { shallow: true })` löst — anders als
  `replaceState` — ALLE Navigations-Hooks aus, bei jeder URL-Spiegelung im
  Shorts-Feed liefen Drawer, Menüs, Miniplayer und Scroll-Wiederherstellung an;
  der `snapshot()`-Helfer hat ein anderes Timing als das, worauf die
  Zurück-Logik baut (E2E `kanal-zurueck.mjs`). Umstieg nur mit Prüfung jedes Hooks.
  `replaceState` ist jetzt ASYNCHRON — `location` zieht erst danach nach. Wer
  danach im selben Durchgang wieder von `location.href` ausgeht, baut auf der alten
  Adresse auf (Shorts-Feed: `?list=` kam zurück) — deshalb merkt sich die
  Spiegelung dort die zuletzt angeforderte Adresse. `load` feuert jetzt, BEVOR die
  App geladen ist (start.js → init → app.js nacheinander, hydratisiert ~80 ms
  später): Die E2E-Tests warten nach `goto`/`reload` auf `<html data-hydrated>`
  aus dem Root-Layout (`e2e/lib/browser.mjs`), sonst verpuffen frühe Klicks.
- Svelte 5 Runes (`$props`, `$state`), keine Legacy-Syntax. UI-Texte über `t()`
  (Deutsch + Englisch in `#lib/i18n/de.ts`/`en.ts`), nie fest im Markup.
- **Sprachen** (`#lib/i18n`): `t()` bleibt synchron, die Wörterbücher kommen aber
  NACHGELADEN — das Root-Layout (`+layout.ts`) lädt die aktive Sprache vor dem
  ersten Rendern, `changeLocale()` lädt erst und schaltet dann um. Nie
  `import { de } from './de'` o. Ä. statisch: dann landen beide wieder im
  Start-Bundle (vorher 38 von 150 kB gzip). Auf dem Server liest `t()` die
  Sprache der LAUFENDEN Anfrage (AsyncLocalStorage in `hooks.server.ts`) —
  ein gemeinsamer Zustand ließ von 24 gleichzeitigen Anfragen 12 in der
  falschen Sprache rendern.
- **Übersetzen heißt ALLES**: auch Platzhalter, `aria-label`/`title`, Select-Optionen,
  `confirmDialog`, Toasts und Fehler, die als Toast landen (`lib/push.ts`).
  Beschriftete Listen (Status, Tabs, Optionen) tragen `MessageKey`s und übersetzen
  beim Rendern — `t()` in einer einmal ausgewerteten Konstante wechselt die Sprache
  nicht mit. Sätze mit `<code>`/`<strong>` in Teilschlüssel zerlegen, Leerzeichen
  dann IM Wert (`' an yt-dlp übergibt.'` vs. `'. It is …'`), nicht im Markup.
  Datum/Uhrzeit über `intlLocale()`/`formatDateTime()` aus `#lib/format`, nie
  `'de-DE'` fest. Seitentitel `pageTitle(t(…))` — der Instanzname gehört nie ins
  Wörterbuch. Loader übersetzen Fehlertexte erst nach `await parent()` (im Browser
  lädt das Root-Layout das Wörterbuch). E2E `i18n-verwaltung.mjs` prüft 34 Admin-,
  Studio-, Upload- und Token-Seiten auf Englisch.
- **Wörterbuch in zwei Teilen**: `de.ts`/`en.ts` = Kern (jede Seite, 14 kB gzip),
  `de-manage.ts`/`en-manage.ts` = Texte, die NUR Admin, Studio, Upload und API-Token
  brauchen (20 kB) — deren Layouts/Loader rufen `loadManageTexts()` nach
  `await parent()`, der Server lädt beide. Wohin ein neuer Schlüssel gehört, prüft
  `apps/web/scripts/i18n-split.mjs` VOR jedem Web-Build über den Import-Graphen:
  Nutzt eine Datei, die eine normale Seite einbindet, einen Verwaltungs-Schlüssel,
  bricht der Build mit der Liste ab. Im Zweifel in den Kern.
- **Start-Bundle schlank halten** (`#lib/lazy.svelte.ts`): Selten gebrauchte, global
  eingehängte Teile kommen nachgeladen — Menü-Renderer (im Leerlauf vorab), Teilen samt
  QR, Playlist-Dialog, Warteschlange, Fernbedienung (`tv.svelte.ts` lädt `tvRemote` erst
  bei `tv.active`), Cast-Empfänger, Watch Party. Startseite 132 → 99 kB gzip. Einbinden
  `{#if x.component}<x.component … />{/if}` DIREKT im steuernden Block — ein `{#await}`
  dazwischen verschluckt das Ausblenden (Übergänge sind lokal zu ihrem Block). Watch
  Party: Das Layout ruft `initParty` erst, wenn der Tab eine gemerkt hat oder eine Seite
  das Modul lädt (`party/presence.svelte.ts`), und das in ZWEI Effekten — in einem liefe
  es durch das eigene Laden doppelt (Abbau + Neuaufbau der fortgesetzten Party).
  E2E `nachladen.mjs` prüft, dass die Startseite diese Chunks nicht anfordert.
- **hls.js in zwei Varianten** (`loadHls(src)` aus `#lib/hls.ts`): Runner-Ausgabe
  (`/media/videos/…`, Ton im Segment, Untertitel als `<track>`) spielt mit `hls.js/light`
  (110 statt 172 kB gzip), alles andere — PeerTube, Remote-Proxy, Live über MediaMTX —
  mit der vollen. Eine getrennte Tonspur (`EXT-X-MEDIA:TYPE=AUDIO`) spielt die leichte
  STUMM und ohne Fehlermeldung (gemessen). E2E `hls-variante.mjs`.
- **Server-Meldungen sprechen die Sprache des Aufrufers** (`lib/i18n.ts`, gettext-Stil):
  Der DEUTSCHE Text im Code ist der Schlüssel, `src/i18n/en.ts` die englische Fassung.
  Werte als `{name}` + params (`new ApiError(400, 'X', 'Maximal {max} Kanäle.', { max })`),
  nie als Template-String — der ließe sich nicht nachschlagen; Funktionswerte
  formatieren in der Zielsprache (Größen, `oder`/`or`). Übersetzt wird beim Ausliefern:
  Error-Handler, `errorBody(req, …)` für Hooks, WebSocket-Fehler (`?lang=` hängt
  `wsUrl()` an, am Handshake gibt es keine Header). Sprache: `?lang=` → Cookie
  `mt_locale` → Accept-Language, ohne Angabe Deutsch (Skripte, Tests). Die App setzt
  Accept-Language selbst, der SSR-Proxy reicht die Seitensprache an interne
  Anfragen. `tests/i18nMessages.test.ts` sammelt alle Meldungen per TS-Parser und
  verlangt eine Übersetzung mit gleichen Platzhaltern. Broadcasts an viele
  Zuschauer (Chat-Systemmeldungen) gehen STRUKTURIERT raus (`kind` + Namen), jeder
  Client formatiert selbst. Standardkategorien (Migration 0022) übersetzt
  `categoryName()` aus `#lib/categories.ts`, solange der Admin sie nicht umbenannt hat.
- **Push-Nachrichten und Mails in der Sprache des Empfängers** — sie entstehen ohne
  Anfrage: `users.locale` (Migration 0079), gemerkt bei Registrierung/Anmeldung/OIDC
  (nur wenn die Anfrage etwas sagt, `explicitLocaleOf` — ein Skript ohne Header setzt
  nichts zurück) und über `PATCH /users/me/locale`, das das Root-Layout bei jedem
  Wechsel schickt (die eigene Meldung zählt dort als Serverstand — `data.user` bleibt
  bis zum Neuladen veraltet). Push-Texte als `msg()`: `sendPushToUser` übersetzt je
  Empfänger, die Sprache kommt in DERSELBEN Abfrage wie die Abos; Nutzerinhalte
  (Titel, Kommentar) als Zeichenkette bleiben unübersetzt. Mails: Sprache der Anfrage,
  der Passwort-Reset die des KONTOS (die Mail liest der Inhaber).
- **Server-Tests nie mit statischem Import von env/DB-Modulen** (`services/*`, `db/*`,
  `app`) — die laden vor `createTestApp()` und träfen die Standard-DB. Die
  Vitest-Konfiguration setzt dafür eine Wegwerf-`DATABASE_URL` als Netz.
  `createTestApp()` löscht Datenbank und Medienordner wieder beim `app.close()`:
  `/tmp` liegt oft im Arbeitsspeicher (tmpfs), und ohne das blieben an einem
  Arbeitstag 3 GB liegen.
- **svelte-check ohne Warnungen** (`pnpm check` bricht bei Warnungen ab): Seitendaten
  nie still als Anfangswert fangen (`$state(data.x)`). Entweder überschreibbares
  `$derived(data.x)` — Spiegel mit lokaler Überschreibung, folgt neuen Daten (Zähler,
  Listen) — oder ausdrücklich `untrack(() => …)` bzw. ein Schnappschuss
  `const initial = untrack(() => data.video)` für Formulare: Ein Neuladen der Daten
  (Polling, nach dem Speichern) darf keine ungespeicherte Eingabe überschreiben —
  überschreibbares `$derived` täte genau das. Dass ein ANDERES Video/ein anderer Kanal
  die Seite neu aufbaut, besorgt das Root-Layout (`{#key page.url.pathname}`); E2E
  `studio-wechsel.mjs` schlägt an, falls das wegfällt. Kehrseite: Was die Seite aus
  `data` ANZEIGT (Link, Format, Reiter), zieht nach dem Speichern nur nach, wenn die
  Daten neu geladen werden — Studio-Editor: `invalidate('app:studio-video')`
  (E2E `studio-format.mjs`; vorher blieb ein Formatwechsel bis F5 unsichtbar).
- **Props sind Getter**: `<Kind id={stream.id} />` liest im Kind bei JEDEM
  Zugriff `stream` — ein Effekt, der `id` liest, hängt am ganzen Objekt und läuft
  bei jeder Neuzuweisung von `stream` neu, auch wenn `id` gleich bleibt. Teure
  Effekte (WebSocket, Laden) deshalb an `const x = $derived(prop)` hängen
  (meldet nur echte Wechsel), und gepollte Objekte nur bei echter Änderung
  neu zuweisen. Der Live-Chat im Dashboard verband sich so alle 3 s neu.
- **Abfragen im Takt** (Zähler, Live-Status, Fortschritt) IMMER über
  `pollWhileVisible(fn, ms)` aus `#lib/poll.ts` statt `setInterval`: ruht im
  versteckten Tab (Browser bremsen den erst nach Minuten) und holt beim
  Zurückkehren sofort nach. Reine Anzeige-Ticker (Uhrzeit) dürfen `setInterval`.
- **Zurück landet an derselben Stelle** (`snapshot` im Root-Layout): SvelteKit merkt
  sich nur den Fenster-Scroll und setzt ihn VOR den Seiten-Snapshots — mobil scrollt
  aber `<main>`, und das stellte niemand wieder her (Zurück = ganz oben). Das Layout
  setzt beides selbst, nach `tick()`: Erst dann hat die Seite ihren Zustand zurück
  und wieder ihre Höhe. Seiten mit Reitern oder nachgeladenen Listen exportieren dafür
  einen eigenen `snapshot` (Vorbild Kanalseite: Reiter im Snapshot, Listen in einem
  Zwischenspeicher im Arbeitsspeicher — SvelteKit schreibt Snapshots bei jedem
  Verstecken des Tabs in den sessionStorage). E2E `kanal-zurueck.mjs`.
- Design: Dark Mode ist Default; Farb-Tokens in `apps/web/src/app.css` (`--color-surface*`,
  `--color-accent`, `--color-line`) — keine hartkodierten Hexwerte in Komponenten.
- **Kontrast (WCAG 2.1 AA, E2E `barrierefreiheit.mjs` mit axe in BEIDEN Themes)**:
  Akzent als Schrift IMMER `text-accent-text`, nie `text-accent` — keine einzelne Farbe
  trägt Weiß (Schaltflächen) UND steht als Schrift auf dunklem Grund; `--mt-accent-text`
  hellt sie je Theme auf bzw. dunkelt sie ab (`color-mix`, `#lib/contrast.ts` rechnet
  identisch für den Hinweis bei der Akzentwahl im Admin). Standard-Akzent `#e11d48`
  (Weiß 4,7:1; das frühere `#f43f5e` nur 3,7:1). Der Light-Mode dunkelt neben zinc auch
  die Status-Töne (`red/amber/emerald/green/blue/purple-400`) ab — sie sind für dunklen
  Grund gemacht; `.theme-dark` stellt sie wieder her. Doppelte Links (Vorschaubild neben
  Titel) `tabindex="-1" aria-hidden="true"`.
- **Scrollbalken** global in `app.css` (`@layer base`, nur `(hover: hover) and
(pointer: fine)` — Touch/App/TV behalten die Overlay-Balken), Farbe über das
  Token `--mt-scrollbar-thumb` (je Theme inkl. `.theme-dark`). Keine eigenen
  Scrollbar-Klassen an Komponenten: `[scrollbar-width:…]` schaltet in Chromium
  die `::-webkit-scrollbar`-Regeln des Elements ab. Ausblenden per Utility
  (`[scrollbar-width:none]`) geht weiter — deshalb der Layer. Kein `color-mix()`
  in den Pseudo-Element-Regeln: Tailwind verschachtelt dafür ein `@supports`,
  und das verwirft Chrome unter einem Pseudo-Element.
- **Akzentfarbe gehört der Instanz** (Admin → Einstellungen → `accentColor`, Default
  `DEFAULT_ACCENT_COLOR` aus `@meshtube/shared`). Weg: `instance_settings` →
  `GET /instance/config` → `hooks.server.ts` stampft `--mt-accent` ins `<html style>`
  (SSR, kein Farbsprung) + `$effect` im Layout (nach dem Speichern).
  Die `@theme`-Indirektion `--color-accent: var(--mt-accent)` ist PFLICHT — bei
  statischem Hex faltet Tailwind `bg-accent/10` zur Buildzeit zu festem RGBA.
- **Der Instanzname ist nie hartkodiert**: `instanceName()` / `pageTitle()` aus
  `#lib/instance.svelte` (liest `page.data.config`) in Header, Drawer, `<title>`
  und Meta-Tags. Serverseitig ebenso: AP-Instanz-Actor, oEmbed-`provider_name`,
  Mail-Absender und -Texte ziehen `settings.instanceName`.
- **Link-Vorschauen**: Jede teilbare Seite setzt im `<svelte:head>` og:/twitter:-Tags
  (Start, Watch, Kanal, Live-Stream, Live-Übersicht, Playlist, Tag). Helfer in
  `#lib/meta.ts`. Ein Vorschau-Crawler holt die Seite EINMAL und liest nur das
  SSR-HTML — er führt kein JS aus und kennt weder `resolveUrl()` noch
  `mediaBaseUrl`, deshalb `absoluteUrl(origin, …)` und `origin: url.origin` im
  Loader (ein relativer `/media`-Pfad ergibt schlicht kein Bild).
  `metaDescription()` macht aus der Markdown-Beschreibung eine Zeile;
  `previewImage()` wählt breites Bild (Standbild/Banner/Cover) →
  `summary_large_image`, sonst Avatar → `summary`, sonst `/og-image.png` — ein
  quadratischer Avatar in der großen Karte wird auf 1.91:1 beschnitten, übrig
  bliebe ein Streifen. Maße (`og:image:width/height`) nur angeben, wo sie fest
  stehen (Video-Thumbs); das Live-Standbild erbt das Format der Quelle.
- **Suchmaschinen**: `robots.txt` + Sitemaps mit Video-Erweiterung erzeugt der
  API-Server (`routes/seo.ts`, 1 h Cache, nur Gast-Sichtbares, keine föderierten);
  Web-Proxy und Vite reichen `/robots.txt`, `/sitemap.xml`, `/sitemaps/` durch.
  `robots.txt` sperrt `/api/` (außer oEmbed) und `/search` — Crawler sollen nicht die
  teuren Abfragen abgrasen. Watch/Shorts tragen ein schema.org-`VideoObject` im SSR:
  `<svelte:element this={'script'} type="application/ld+json">{jsonLd(…)}` — ein
  eingebettetes `<script>` im Markup setzt Svelte NICHT ein, und `{@html}` meidet das
  Projekt; `jsonLd()` schreibt `< > &` als Unicode-Escapes (ein `</script>` im Titel
  beendete sonst das Element). Nicht öffentliche Videos: `noindex` statt VideoObject.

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
- **Übergabe zwischen nativer App und Browser** (`services/handoffCodes.ts`,
  `routes/handoff.ts`, Tabelle `handoff_codes`): Einmal-Codes, 60 s, nur Hash,
  eingelöst per `DELETE … RETURNING` (genau einmal — auch ein Fehlversuch
  verbraucht den Code), Aufräumen im Job `retention`. OIDC für die App:
  `/auth/oidc/login?app=1&challenge=<base64url(sha256(verifier))>` → der Callback
  legt KEINE Session an, sondern leitet auf `meshtube://auth/callback?code=…`
  (Fehler `?error=…`); `POST /auth/app/exchange {code, verifier}` →
  `{ user, sessionToken }`. Grund: Das Custom-Scheme kann jede installierte App
  registrieren — ein Token in der URL wäre abgreifbar. `?app=1` OHNE challenge
  (→ `?token=`) ist Altlast für alte Capacitor-Builds. Studio/Verwaltung im
  Custom Tab: `POST /auth/web-session {next?}` (nur Session — API-Token per
  Default-Deny gesperrt) → `{ url, expiresIn }`; `GET /auth/web-session/:code`
  setzt das Cookie (keine zweite Session, wenn der Browser schon als derselbe
  Nutzer angemeldet ist) und leitet auf `next` (`safeNextPath`); abgelaufen →
  `/login?error=web_session_expired&next=…`.
- Eigenes Konto: `PATCH /users/me {displayName}` (OIDC → 403 `OIDC_MANAGED`,
  Anmeldung und Sync überschreiben den Namen; Web: Einstellungen → Profil),
  `POST /users/me/password {currentPassword, newPassword}` (nur lokal; falsches
  Passwort 400 `INVALID_CURRENT_PASSWORD` — ein 401 hieße für Clients
  „abgemeldet"; beendet alle ANDEREN Sitzungen und erhöht `mediaEpoch` wie der
  Reset).
- **Zur Anmeldung immer mit Rücksprung** (`#lib/loginLink.ts`): `loginHref()` in
  Komponenten/Handlern, `loginPath(url)` in Loadern — nie `'/login'` fest. Sonst
  landet ein Gast, der liken/abonnieren/kommentieren wollte, nach der Anmeldung
  auf der Startseite statt beim Video.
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
  `maxUploadMb`). `onUploadFinish` prüft die ersten Bytes auf die Container-
  Familie (`lib/videoSignature.ts`: ISO-BMFF bzw. EBML) — passt sie nicht zur
  Endung, 415 `CONTENT_MISMATCH`, kein Original, kein Job. Nach Abschluss: Original unter `MEDIA_DIR/videos/<id>/`,
  Status `queued`, BullMQ-Job in Queue `transcode` (Worker kommt in Phase 3).
  Entwurf UND tus-Erstellung prüfen dieselbe Regel (`assertChannelEditor`:
  Inhaber, Bearbeiter, Admin); das Kontingent zählt beim Kanal-Inhaber.
  **Die tus-Erstellung merkt die Größe am Entwurf vor** (`reserveUploadQuota`:
  `original_size_bytes`, je Inhaber serialisiert, eigene frühere Vormerkung zählt
  nicht doppelt; abgelehnte Datei → `releaseUploadQuota`) — vorher zählten nur
  FERTIGE Dateien, und fünf gleichzeitige Uploads kamen einzeln durch die Prüfung.
- **Mehrere Uploads gleichzeitig** (`#lib/uploadQueue.svelte.ts`, Web `/upload`):
  Warteschlange als MODUL-Zustand — ein Seitenwechsel in der App bricht nichts ab,
  `UploadMiniBar` (vom Layout nachgeladen über `uploadPresence`, ohne Uploads nicht
  im Start-Bundle) zeigt den Stand und führt zurück; Neuladen/Schließen warnt per
  `beforeunload` (nur solange etwas läuft oder Getipptes ungespeichert ist).
  Entwürfe werden SOFORT angelegt (jedes Video sofort bearbeit-/speicherbar),
  übertragen werden höchstens `MAX_PARALLEL_UPLOADS` (3). Formular je Video
  (`routes/upload/UploadDetailsForm.svelte`), „Auf alle übertragen" kopiert alles
  außer Titel/Beschreibung, „Alle speichern" patcht nacheinander. Das Modul ruft
  kein `t()` — die Leiste hängt am Kern-Wörterbuch, Upload-Texte stehen im
  Verwaltungsteil. Kontowechsel/Abmelden leert die Schlange (`ensureUploadOwner`).
  E2E `mehrfach-upload.mjs`.
- Sichtbarkeit serverseitig erzwungen: `private` nur Owner/Admin (404 für
  andere), `unlisted` nur per Direktlink, nicht-`ready` nur Owner.
  `circle` = Freigabe an ausgewählte Nutzer (`video_audience_members`,
  Pendant zu `channel_audience_members`): zusätzlich zu Inhaber/Bearbeitern/
  Admins sichtbar, erscheint auf der Kanalseite ihrer Mitglieder, aber NIE in
  Feed/Suche/Föderation. Regel gebündelt in `services/videoAudience.ts`
  (`canViewVideoByAudience` + `videoAudienceListSql`); Verwaltung über
  `/api/v1/videos/:id/audience-members`, UI im Studio-Video-Editor
  (`AudiencePicker.svelte`, geteilt mit der Kanal-Sichtbarkeit).
- **Download des Originals** (`mayDownloadVideo`, `services/videos.ts`): Fremde nur bei
  Instanz-Schalter `downloadsEnabled` UND Uploader-Schalter `downloadEnabled`, der
  Kanal-Inhaber IMMER. Dieselbe Regel speist `PublicVideo.downloadable` (danach zeigen Web
  und App „Herunterladen“ — in der App im ⋮-Menü jedes Videos und Shorts) und
  `GET /videos/:id/download`; der /media-Wächter lässt zusätzlich die Moderation an die Datei.
- Tags: normalisiert (lowercase, ohne #), max. 10, n:m über `video_tags`.
- Bilder (User-/Kanal-Avatar, Banner, Thumbnail): Client croppt mit Cropper.js,
  Server re-encodiert IMMER mit sharp zu WebP in fester Zielgröße
  (Avatare 256/512², Banner 1920×600, Thumbs 1280×720) — roher `image/*`-Body,
  Antwort `{ url }`.
- **Vorschaubilder in Karten**: `?w=320|640` an einem Video-Standbild liefert eine
  kleine Variante (`services/thumbVariants.ts`: beim ersten Abruf per sharp neben
  dem Original, gleicher Zugriffsschutz, neu erzeugt, wenn das Original jünger
  ist — ein Schnitt schreibt `thumb-1.webp` unter demselben Namen). Im Web über
  `#lib/thumbs.ts`: Raster-Karten `thumbSrcset()` + `sizes`, feste kleine Bilder
  `thumbUrl()`. Poster/Player bleiben beim Original. Startseite: 58 statt 306 kB.
- Web: `/upload` (Drag & Drop mehrerer Dateien + tus-Progress + Metadaten je Video), `/studio`
  (Video-Tabelle), `/studio/channels` (+ Edit mit Crop-Uploads),
  `/channel/[handle]` (Banner, Tabs Übersicht/Videos/Shorts/Über — Übersicht ist
  Standard und zeigt Anrisse: Neueste, Shorts-Reihe, Beliebteste; Videos/Shorts
  laden per Infinite Scroll nach; nach „Zurück" wieder der zuletzt offene Reiter
  samt nachgeladener Seiten an derselben Stelle), `/watch/[id]`
  (Player-Platzhalter bis Phase 4), `/settings` (User-Avatar).
  Der Video-Zähler im Kanal-Kopf zählt NUR, was der Zuschauer auch sehen darf
  (`countChannelVideos` teilt die Bedingungen mit `listChannelVideos`) — sonst
  verspricht ein frisch importierter Kanal Hunderte Videos, die noch in der
  Transkodierung stecken.

## Transcoding & Import (Phase 3)

- Runner (apps/runner) authentisieren sich mit Bearer-Token (`mtr_…`, Erzeugung:
  `POST /api/v1/admin/runners`, Klartext nur einmal sichtbar). Env: SERVER_URL,
  RUNNER_TOKEN, WORK_DIR, POLL_INTERVAL_MS. Braucht ffmpeg/ffprobe im PATH,
  für Importe zusätzlich yt-dlp (Arch: `pacman -S yt-dlp`; Docker-Image enthält beides).
- Jobs liegen in der DB (`transcode_jobs`, type 'transcode'|'import'|'caption'|'storyboard'), Claim ist
  atomar (UPDATE mit status-Bedingung). Fortschritt/Fehler über
  `/api/v1/runner/jobs/:id/{progress,complete,fail}`; max. 3 Versuche, dann
  Video-Status `failed`. Watchdog (BullMQ, 60 s) reiht Jobs verwaister Runner neu
  ein und löscht verlassene Upload-Entwürfe (> 24 h). Der Runner meldet im Heartbeat
  seine laufenden Jobs (`jobs`); was der Server ihm darüber hinaus zuschreibt, kommt
  sofort zurück (`releaseDroppedJobs`) — sonst blieb ein beim Runner-Neustart
  abgebrochener Untertitel-Job für immer „processing" und hielt das Nachrüsten an.
- Pipeline: Original herunterladen (bzw. yt-dlp bei Import) → ffprobe →
  Shorts-Erkennung (≤ 60 s + Hochformat) → HLS-Ladder (1080/720/480/360, nur
  Stufen ≤ Quellhöhe, h264 CRF 23 + AAC, 4-s-Segmente, Master-Playlist manuell) →
  3 Thumbnails + animiertes Preview (WebP) → Bildstreifen fürs Spulen (nicht bei
  Shorts) → Upload zurück zum Server → complete (setzt ready, hlsPath, publishedAt
  falls null).
- **Vorschaubilder beim Spulen** (`videos.storyboard`, JSON bzw. `'none'`): EIN JPEG
  `thumbs/storyboard-<ts>.jpg` (Zeitstempel im Namen — `/media` ist `immutable`),
  bis 100 Kacheln à 160 px Breite, 10 Spalten, nur Keyframes (`-skip_frame nokey`,
  ~0,2 s für 3 min; das letzte per `tpad` bis zum Ende verlängert — es liegt oft Sekunden
  davor, die Endkacheln blieben sonst schwarz). Kachel i = Bild bei i·Intervall; Web (Tooltip,
  `background-position`) und App (Blase der `SeekBar`, Coil + Canvas) nehmen die
  NÄCHSTGELEGENE (gerundet, wie die Zeit darunter). Ältere Videos rüstet der Job-Typ
  `storyboard` nach (`services/storyboards.ts`, je 10, solange keiner offen ist —
  beim Start, stündlich in `retention`, nach jedem abgeschlossenen Job). Er geht NUR
  an Runner, die beim Claim `capabilities: ['storyboard']` melden (ein alter Runner
  hielte ihn für einen Transcode), wird als letzter geclaimt, lässt den
  Video-Status in Ruhe (`touchesVideo`) und setzt nach 3 Fehlversuchen `'none'`.
  E2E `spul-vorschau.mjs`.
- Import (`POST /api/v1/videos/import` {channelId, url}): Runner holt Video +
  Metadaten (Titel/Beschreibung/Tags) via yt-dlp, lädt auch das Original hoch.
- Kanal-Import (`POST /api/v1/channels/import` {url, maxVideos, contentKind}):
  eigener Job-Typ `channel-import` (Tabelle `channel_import_jobs`, vom Runner vor
  Video-Jobs geclaimt). Runner liest via yt-dlp Kanalname/Beschreibung/Avatar/
  Banner + Videoliste (`fetchChannelInfo`), Server legt Kanal an (Owner =
  Starter), übernimmt Avatar/Banner (von Remote-URL → sharp → WebP) und reiht
  pro Video einen normalen Import-Job ein. Status: `GET /api/v1/channels/import/mine`.
- **Videos oder Shorts** (`contentKind`: all|videos|shorts, auf
  `channel_import_jobs` UND `channel_syncs`, Migration 0073 — im Sync jederzeit
  umstellbar, das ist der „nachträglich"-Weg): Bei YouTube liest der Runner den
  passenden Kanal-Reiter (`/videos` bzw. `/shorts`, `channelTabUrl`) — exakt und
  schnell. Quellen OHNE Reiter (PeerTube, TikTok) liefern in der flachen Liste
  keine Dauer; dort listet der Runner deshalb ausführlich (ein Metadaten-Abruf je
  Video, wie beim Startdatum-Filter) und filtert über `shortMaxSeconds` — aber
  nur bis 500 Videos pro Lauf, darüber bliebe ein Import stundenlang am Auflisten
  und holt lieber zu viel. Die Reiter-Erkennung an der URL gilt NUR für
  youtube.com: Bei PeerTube endet die normale Kanalseite ebenfalls auf `/videos`
  und enthält beides. Was hereinkommt, wird zusätzlich fest eingestuft
  (`videos.shortPreference`) — sonst landete ein 90-Sekunden-Short aus dem
  Shorts-Reiter bei einer 60-s-Grenze wieder unter den Videos.
- **Offene Seiten ziehen nach**: Watch-Seite und Shorts-Feed zeigen ein nicht
  fertiges Video über `VideoProcessingState.svelte`. Bei queued/processing pollt
  es alle 3 s `GET /videos/:id` (dort hängt für `processing` der
  Runner-Fortschritt als `processingProgress` dran — nicht fertige Videos sieht
  ohnehin nur Inhaber/Moderation) und meldet JEDE Abweichung vom angezeigten
  Stand (Status, Import-Metadaten, Änderung im Studio). Die Watch-Seite lädt per
  `invalidate('app:watch')` neu. Im Shorts-Feed steht der Short als erste Karte
  (früher 404 im Loader) und wird AN ORT UND STELLE ersetzt: Der Feed übernimmt
  `data.items` nur einmal, ein Neuladen der Route käme dort nie an.
- Geplante Veröffentlichung: `publishedAt` in der Zukunft ⇒ Video wird bis dahin
  wie privat behandelt (Watch 404, nicht in Listen). Eigener DateTimePicker in
  `apps/web/src/lib/components/DateTimePicker.svelte` (kein natives datetime-local).
- UI-Konvention: KEINE Browser-alert/confirm — `confirmDialog()`/`toast()` aus
  `#lib/ui.svelte` (UiHost im Layout). Tag-Eingabe mit globalen Vorschlägen
  (`GET /api/v1/tags/suggest?q=`).

## Admin-Panel (Phase 6, vorgezogen)

- UI unter `/admin` (nur role=admin, Guard in `+layout.ts`): Übersicht (Stats),
  Einstellungen, Nutzer, Videos, Kanäle, Runner, Audit-Log.
- Nutzer-Moderation: Rolle ändern, Sperren (`bannedAt` → Sessions sofort
  invalidiert, Login 403 BANNED, gilt auch für OIDC), Löschen (inkl. Kanäle,
  Videos, Mediendateien). Schutz: nie sich selbst verwalten, Admins nicht sperrbar.
- Admin darf fremde Videos/Kanäle löschen (assertChannelOwner lässt role=admin durch).
- Alle Admin-Aktionen landen im `audit_log` (actor, action, target, detail).
- Weitere UI-Konventionen: Lightbox über `openLightbox()` aus `#lib/ui.svelte`
  (Kanal-Avatar/Banner klickbar); Handle-Eingaben mit Echtzeit-Verfügbarkeitscheck
  (`HandleInput.svelte` → `GET /api/v1/channels/handle-available`).
- Tabellen (Admin + Studio) GLOBAL: unter `md` eine gestapelte Karten-Liste
  (`space-y-2 md:hidden`, Karte `border-line bg-surface-2/40 rounded-xl border p-3`),
  die Tabelle selbst `hidden md:block` — kein horizontales Scrollen auf Mobile.
- Upload-Entwürfe (status `uploading`) erscheinen in KEINER Liste (auch nicht beim
  Owner) und werden nach 24 h automatisch gelöscht.
- **Studio-Fortschritt** pollt gezielt: `GET /videos/mine?ids=a,b,…` (max. 100, nur
  eigene, ohne Suche/Art/Cursor) für die sichtbaren Videos in Verarbeitung —
  die erste Listenseite allein ließ nachgeladene Seiten auf „wird verarbeitet" stehen.
- **Speicher-Kontingent** (`GET /api/v1/videos/quota`, Summe aus
  `videos.storage_bytes` mit Fallback auf die Originalgröße): Die Anzeige
  `QuotaUsage.svelte` lädt sich NUR beim Mounten. Jede Stelle, die den Verbrauch
  verändert, muss `refresh()` über `bind:this` anstoßen — im Studio hängt das an
  `refresh()` (Löschen einzeln und in Auswahl) und am Fortschritts-Polling, aber
  dort nur bei Statuswechsel: Die endgültige Größe steht erst nach dem Transcode
  fest, alle 5 Sekunden nachzufragen wäre verschenkt.

## Feed, Suche & Player (Phase 4)

- Feed: `GET /api/v1/videos/feed?type=video|short&cursor=` — nur public+ready+
  veröffentlicht, sortiert nach publishedAt; Startseite mit Infinite Scroll +
  Shorts-Reihe.
- Suche: FTS5-Tabelle `videos_fts` (Custom-Migration 0007), gepflegt über
  `src/services/search.ts` (reindexVideo/removeFromIndex/reindexChannelVideos —
  bei Video-CRUD, Tag-Änderung, Import-Abschluss, Kanal-Umbenennung).
  `GET /api/v1/search?q=&type=` (type auch `channel`) liefert `{ items, channels }`;
  Kanal-Suche via LIKE auf name/handle. Erfolgreiche Suchen landen normalisiert in
  `search_queries` (count/lastSearchedAt) → `GET /api/v1/search/suggest?q=`
  ({ queries, channels }; leeres q = Top-Suchen). Web: `SearchBox.svelte`
  (Topbar + mobil auf /search) mit letzten Suchen (localStorage
  `mt_recent_searches`), Meistgesucht + Kanal-Treffern, ↑/↓/Enter.
- **Die Suche wächst nicht mit dem Katalog.** Für `ORDER BY rank` bewertet FTS5
  JEDEN Treffer (bm25) — ein Allerweltswort kostete bei 100 000 Videos 81 ms.
  `searchVideos` nimmt deshalb nur die jüngsten `SEARCH_WINDOW` (2000) Treffer
  in rowid-Folge und filtert und sortiert sie in EINER Abfrage; vorher kamen die
  besten 100 aus dem Index, wurden einzeln geladen (bis 207 Anweisungen), und die
  Filter griffen erst nach dem Schnitt („nur Shorts" fand oft nichts). Welche
  FTS-Zeile zu welchem Video gehört, steht in `video_search_rows` (Migration
  0082): `video_id` ist in FTS5 NICHT indiziert — jedes Löschen las den ganzen
  Index, und der Abgleich beim Start war quadratisch (20 000 Videos: 83 s, bevor
  der Server den ersten Request annahm; jetzt 75 ms bei 100 000). Die Zuordnung
  hat bewusst keinen Fremdschlüssel: Kaskaden (Kanal, Konto, Entwürfe) räumt
  `pruneSearchIndex` weg (stündlich im Job `retention` und beim Start).
  Föderierte Videos sucht `searchRemoteVideos` per LIKE je Wort, nicht als
  Phrase; die Menge begrenzt die Aufbewahrung.
- Kanalseite: Sortier-Chips Neueste/Beliebt/Älteste —
  `GET /api/v1/channels/:handle/videos?sort=newest|popular|oldest`
  (popular ohne Cursor-Pagination).
- Views: `POST /api/v1/videos/:id/view` — Client sendet nach ≥ 10 s Wiedergabe;
  Dedup pro Zuschauer (Session-User oder IP+UA) über Valkey SET NX EX 6 h,
  In-Memory-Fallback (`src/services/views.ts`).
- Tag-Seiten: `GET /api/v1/tags/:name/videos`, Web `/tag/[name]`.
- Player: Custom-Player in `Player.svelte` (hls.js, eigene Controls, Kinomodus,
  Statistik-Overlay, eigenes Rechtsklick-Kontextmenü, ?t=-Zeitstempel).
- previewUrl (animiertes Hover-WebP) + views sind Teil von PublicVideo.

## Föderation, Abos & Verlauf (Phase 7)

- ActivityPub unter Root-Pfaden: `/.well-known/webfinger`, `/nodeinfo/2.0`,
  `/ap/actor` (Instanz), `/ap/channels/:handle` (Group), `/ap/accounts/:handle`
  (Person, teilt Kanal-Keypair), `/ap/videos/:id`, Inboxes (`/ap/inbox` shared).
  Vite-/SSR-Proxys leiten diese Pfade an den API-Server weiter.
- HTTP-Signaturen (draft-cavage, RSA-SHA256) in `src/lib/httpSignature.ts`;
  Kanal-Keypairs lazy in `channels.apPublicKeyPem/apPrivateKeyPemEnc`
  (privater Schlüssel verschlüsselt), Instanz-Keypair in instance_settings.
- Eingehend (`services/federation.ts`): Follow→Accept, Undo, Create/Update/
  Announce Video (nur von gefolgten Actors; remote_videos speichert nur
  Metadaten + Remote-HLS-URL), Delete. Signatur + Digest werden erzwungen.
  Follows gelten für den Group- UND den Person-Actor (`followTarget`) — beide
  abonnieren denselben Kanal, das Accept kommt vom jeweils gefolgten Actor
  (Mastodon verwirft es sonst).
- Ausgehend: Video-Publish/Update/Delete an Follower-Inboxes (BullMQ-Queue
  `ap-delivery`, 5 Versuche mit Backoff; im Test synchron). Erstveröffentlichung
  = `Create` (Person-Actor) + `Announce` (Kanal-Actor) wie bei PeerTube; der
  Create ist das, was Microblogs ohne Announce-Verarbeitung sehen. Ausgehende
  Follows laufen über den Instanz-Actor (ein Follow pro Remote-Actor, egal wie
  viele lokale Abonnenten).
- **Mastodon**: bekommt Titel + Link und baut daraus eine Vorschaukarte; der
  Player kommt aus der oEmbed-Discovery der Watch-Seite (`/api/v1/oembed` →
  iframe auf `/embed/:id`, `frame-ancestors` dafür in `hooks.server.ts`
  gelockert). Video-Objekte tragen deshalb bewusst KEIN `attachment` —
  Statuse mit Medien zeigen in Mastodon keine Vorschaukarte mehr.
- Admin: `federationEnabled` + `federationBlockedDomains` (Settings).
- **Admin → Föderation** (`/admin/federation`, `services/federationAdmin.ts`):
  fremde Fediverse-Quellen in BEIDEN Richtungen auflisten und entfernen —
  „Abonniert" (wir folgen, aus `remote_actors`) und „Abonnenten" (fremde Instanz
  folgt unseren Kanälen, aus `channel_followers`). `removeRemoteSource` schickt
  erst ein Undo-Follow (Fehler werden geschluckt — eine tote Instanz darf das
  Aufräumen nicht blockieren) und löscht dann remote_videos samt Reaktionen/
  Kommentaren, alle `follows`, `channel_followers` und den Actor.
  `removeRemoteFollower` kappt NUR die eingehende Richtung.
  Domain sperren (`blockRemoteDomain`) trägt in `federationBlockedDomains` ein
  UND entfernt alles Bestehende von dort inkl. Subdomains — eine Sperre, die
  Vorhandenes stehen lässt, wäre als Moderationsaktion wertlos.
  Eingehende Follows nimmt MeshTube automatisch an (kein Pending wie PeerTube),
  „Entfernen" ist deshalb die Ablehnung.
- Abos: `/api/v1/subscriptions/*` (lokal + remote via WebFinger-Handle),
  Feed mischt lokale + Remote-Videos. Verlauf: `watch_history` (Upsert beim
  View-Ping), `/api/v1/history`.
- **Analytics-Zeiträume**: `?range=7d|28d|90d|12m|all` an `/admin/analytics`,
  `/channels/:id/analytics` und `/videos/:id/analytics`. Der Server verdichtet
  lange Zeiträume selbst (`resolveStatsRange` → Bucket day/week/month; 365
  Tagespunkte wären im Diagramm unlesbar) und liefert `range` mit Bucket +
  Zeitraum-Summen mit. Die Buckets entstehen in TS, nicht in SQL — `strftime`
  bzw. `date_trunc` sind nicht portabel (Phase 9: PostgreSQL).
- **Abonnenten-Liste** (Studio → Abonnenten, `/studio/subscribers`):
  `GET /api/v1/channels/subscribers?q=&channelId=&cursor=` mischt lokale Abos
  (`follows`) und föderierte Follower (`channel_followers`) zu EINER Liste,
  neueste zuerst (`listChannelSubscribers`). Nur für Kanalverwalter — die
  AP-Follower-Collection bleibt nach außen weiterhin leer. Föderierte Einträge
  zeigen `name@domain` und verlinken auf das Profil der fremden Instanz.
- **Engagement föderiert in BEIDE Richtungen** (`services/federatedEngagement.ts`
  für lokale Videos, `services/remoteInteractions.ts` für fremde). Details:
  `docs/foederation.md`. Kernpunkte:
  - `buildVideoObject` sendet `likes`/`dislikes`/`shares`/`comments` als
    Collection-URLs (PeerTube crawlt sie) UND `mt:likesCount`/`dislikesCount`/
    `commentsCount` als Zahlen im Objekt (MeshTube spart drei Fetches).
    Routen: `/ap/videos/:id/{likes,dislikes,shares,comments}` +
    `/ap/video-comments/:id` (einzelne Note).
  - **`updated` = letzte Änderung** (`videos.updatedAt`, Migration 0066), NICHT
    das Veröffentlichungsdatum: Remote-Instanzen erkennen nur daran, dass ihre
    Kopie veraltet ist. Wird bei jeder Bearbeitung und beim Re-Föderieren
    hochgesetzt — sonst bleibt drüben alles auf dem Stand des Erstimports.
  - **PeerTube-Fallen**: `commentsPolicy: 1` ist PFLICHT (PeerTube 6+ liest
    NUR dieses Feld — fehlt es, sind Kommentare drüben deaktiviert und
    eingehende werden abgewiesen); Likes brauchen eine echte `Like`-Activity
    an die Follower (`federateVideoReaction`), die Collection-Zahl allein
    liest PeerTube nicht nach. Video-Objekt-Änderungen erreichen bekannte
    Videos nur per `Update` — `POST /channels/:id/federate` schickt es für
    die neuesten 50 Videos mit.
  - `mt:isShort` transportiert die VOM UPLOADER gewählte Video-Art. Ohne das
    Feld (PeerTube) bleibt die Dauer-Heuristik — sonst wurde ein bewusst als
    „Video" markierter 40-Sekünder drüben zum Short.
  - Eingehend: `Like`/`Dislike`/`Undo`, `Create`/`Update` einer Note,
    `Delete`, `View` auf lokale Videos. Diese Activities kommen von Actors,
    denen hier NIEMAND folgt — deshalb laufen sie vor der Follow-Prüfung,
    müssen aber vom Actor SELBST signiert sein (`isSelfSigned`).
  - Föderierte Kommentare liegen in derselben `comments`-Tabelle
    (`user_id` nullable, dafür `remote_actor_id`/`remote_uri`/`author_name`),
    Reaktionen in `video_remote_reactions`. Die Zähler auf `videos` summieren
    lokal + föderiert (`refreshVideoReactionCounters`).
- **Wiedergabe fremder Videos ist Direktabruf — bis CORS der Gegenseite bricht.**
  peertube.heise.de schickt `Access-Control-Allow-Origin` DOPPELT (nginx +
  Objektspeicher) ⇒ Browser sieht `*, *` ⇒ hls.js scheitert, curl nicht.
  Gegenmittel: signierter Reverse-Proxy `GET /api/v1/remote-media/hls`
  (`lib/remoteMediaProxy.ts` + `routes/remoteMedia.ts`), der Playlists
  umschreibt (auch ABSOLUTE URIs — Segmente liegen oft auf einer CDN-Domain) und
  `Range`/`206` durchreicht. Riegel: nur selbst signierte URLs (kein offener
  Proxy), Ursprungs-Host MIT signiert (sonst wird die Instanz zum Traffic-Relais
  für beliebige Dritt-URLs aus fremden Playlists), SSRF-Guard (IPv6 BYTEWEISE
  prüfen — `[::ffff:127.0.0.1]` normalisiert der URL-Parser zu `[::ffff:7f00:1]`,
  eine Regex auf die punktierte Form ist wirkungslos; die geprüfte Adresse wird
  per eigenem `lookup` an die Verbindung gebunden, sonst DNS-Rebinding),
  Content-Type-Filter + nosniff (kein fremdes HTML unter eigener Domain).
  Domain-Sperre und `federationEnabled` gelten auch hier.
  Wer geproxyt wird, entscheidet `services/remoteMediaHosts.ts` je HOST
  (`remote_media_hosts`, Migration 0067): eigene CORS-Probe wie ein Browser
  (`judgeCorsHeaders`, 24-h-Turnus), Player-Meldungen über
  `POST /api/v1/remote-media/report` (angemeldet, gezählt pro Host+NUTZER, ab 3
  auch ohne Serverbefund), Admin →
  Föderation → Medien-Auslieferung (auto/immer/nie) + Setting
  `remoteMediaProxyEnabled`. Serializer liefern `hlsUrl` + `hlsFallbackUrl`;
  Player/ShortPlayer schalten bei fatalem Netzfehler EINMAL um. Thumbnails
  brauchen das nicht (`<img>` kennt kein CORS). Details: `docs/foederation.md`.
- Runner-Optimierung: Quellen mit kompatiblen Codecs (H.264 + AAC/kein Audio)
  werden nur nach HLS remuxt (Stream-Copy, eine Qualitätsstufe) statt
  transkodiert — nur H.265/VP9/AV1 usw. durchlaufen die volle Ladder.

## Livestreaming (Phase 10, MediaMTX)

- Live läuft über einen externen **MediaMTX**-Server; Wiedergabe DIREKT über
  MediaMTX (WebRTC/WHEP + HLS-Fallback) — **kein Runner-Transcoding**. Der Runner
  greift nur, wenn eine Aufnahme als VOD gespeichert wird (normale Pipeline).
- Konfiguration NICHT in `.env`, sondern in `instance_settings` (Admin):
  `livestreamingEnabled` (Default aus), `livestreamPermission` (all|selected),
  `mediamtxApiUrl`, `mediamtxAuthSecret` (verschlüsselt), `mediamtxRtmpUrl`/
  `WhipUrl`/`HlsUrl`/`MoqUrl`, `mediamtxRecordDir`. Nutzer-Freigabe über
  `users.canLivestream` (nur bei permission=selected; Admins immer).
- `live_streams` (1 Zeile/Kanal): `streamKeyHash`, title/description, category,
  tags (JSON-Text), status offline|live, recordVod, chatSlowModeSeconds,
  startedAt/endedAt. MediaMTX-Pfad = Kanal-Handle; der geheime Key steckt nur in
  den Publish-Credentials.
- Interne Routen (secret im URL-Pfad, kein Session-Auth):
  `POST /api/v1/internal/mediamtx/auth/:secret` (Auth-Hook Publish+Read),
  `.../ready|notready/:secret` (Status). Publish braucht Key (RTMP `?pass=`,
  WHIP Bearer/Basic) oder ein kurzlebiges Valkey-Ticket (Browser-WHIP).
- Status: runOnAvailable/Unavailable + 15-s-Reconciler (Maintenance-Queue) gegen
  die Control-API (`listActivePaths`). Viewer-Zahlen/Kill über die Control-API
  (`lib/mediamtx.ts`). MediaMTX 1.21 hat die Listen umbenannt
  (`/v3/webrtc/sessions` statt `/v3/webrtcsessions` …): erst der neue Name, bei
  404 der alte (`apiFetchCompat`); Kick je Typ über `KICK_ENDPOINTS` (inkl.
  RTMPS/RTSPS/MoQ — vorher zeigten RTMPS/RTSPS auf den falschen Endpunkt).
- **Kurze Abbrüche beenden keinen Stream** (Doku: „Kurze Abbrüche"). Offline
  heißt erst `live_streams.offline_since` + 30 s Gnadenfrist
  (`LIVE_RECONNECT_GRACE_MS`, Reconciler = Backstop, vor dem Beenden fragt
  `finishStreamIfGone` die Control-API). Vorher war jeder Netzwechsel am Handy
  ein Streamende: halbes VOD, Chat geleert, zweiter Stream. Bewusstes Beenden
  geht sofort über `POST /live/studio/:channelId/end` — Studio und App rufen es
  nach dem Auflegen auf, sonst sähen Zuschauer 30 s „geht gleich weiter".
  WHIP/WHEP heilen Netzwechsel per **ICE-Restart** (PATCH sdpfrag an die
  `Location`, `#lib/webrtc.ts` + Android `IceRestart.kt`; gemessen: gleiche
  Session, Pfad bleibt online). Ein Restart auf noch tragender Leitung bleibt
  `connected` — dann selbst `onConnected` melden, sonst hängt „wird
  wiederhergestellt". `close()` schickt DELETE. Der LivePlayer verbindet nach
  einem Abbruch selbst neu, sobald er einmal Bild hatte bzw. der Server
  `reconnecting` meldet. `alwaysAvailable` (MediaMTX) ist bewusst NICHT im
  Einsatz: Spuren müssen vorab feststehen, ein abweichender Publisher wird
  abgewiesen (schon Mono→Stereo), Einschalten trennt den Publisher.
  **Sauberes Ende** (OBS „Streaming beenden") endet SOFORT: Das 3DNS-MediaMTX
  (eigener Fork) setzt in `runOnUnavailable` `MTX_UNAVAILABLE_REASON`
  (`unpublished`|`replaced`|`disconnected`|`closed`), der Hook reicht es mit
  `source=$MTX_SOURCE_ID` weiter. `unpublished` beendet nur bei Stream-Key — der
  Auth-Hook merkt sich Key/Ticket je Session (`services/livePublishers.ts`),
  denn unsere eigenen Clients schicken das WHIP-DELETE auch beim Neuverbinden.
  `replaced` = neuer Publisher, nichts tun. MediaMTX startet Hooks OHNE Shell:
  nur `$VAR`/`${VAR}`, ein `${VAR:-default}` ergibt leer.
- **Zugriffsschutz je Stream** (`live_streams.access`: inherit|registered|circle|
  password + `passwordHash`) gilt ZUSÄTZLICH zu `channels.audience` und kann
  nur verschärfen, nie lockern. Eigener Kreis je Stream
  (`live_stream_audience_members`) — ein öffentlicher Kanal soll einzelne
  Streams schließen können. Durchsetzung über ein signiertes Wiedergabe-Ticket
  (`lib/livePlaybackToken.ts`): Der Player hängt es als `Authorization: Bearer`
  an die MediaMTX-Anfragen (WHEP-POST, hls.js-`xhrSetup`, MoQ-Handshake),
  MediaMTX reicht es als `token` an den Auth-Hook. OFFENE Streams brauchen kein
  Ticket (sonst spielte kein externer Player mehr). Wie beim Medien-Token trägt
  es IDENTITÄT, nicht Erlaubnis — `authorizeRead` prüft gegen die DB (15 s
  gecacht). Im Passwort-Modus fließt der Passwort-Hash in die Signatur.
  **MediaMTX fragt den Hook nur beim AUFBAU einer Session** (WHEP/MoQ immer, HLS
  seit 1.18 je Session statt je Segment) — ein Widerruf erreicht laufende
  Wiedergaben NUR über `services/liveRevocation.ts`: Der Hook merkt sich
  Session-ID (`id` im Payload = Control-API-ID) → Zuschauer + Passwort-Stand in
  Valkey; jede Zugriffsänderung (Modus/Passwort, Stream-/Kanal-Kreis,
  Kanal-Sichtbarkeit, Konto gesperrt/gelöscht) ruft `scheduleLiveRevocation`,
  das jeden Leser nachprüft und nur Unberechtigte bzw. Unbekannte trennt (nicht
  alle: ein getrennter WHEP-Player merkt es erst nach ~8 s). Wer eine neue
  Zugriffsänderung einbaut, muss sie dort anschließen. Kanalsperre beendet den
  Stream (`killStream`). Gesperrte Streams liefern keine `whepUrl`/`hlsUrl` und
  kein Vorschaubild.
- **Live-Embed** `/embed/live/@handle` (`LivePlayer` mit `embed`: füllt den
  iframe, Kanal-Leiste oben, Controls blenden aus; `?autoplay=0` = erst auf
  Klick verbinden, weil jede Auto-Verbindung eine gezählte WHEP-Session ist).
  NUR offene Streams: `PublicLiveStream.embeddable` = `isLiveEmbeddable`
  (nicht geschützt UND Kanal nicht gesperrt) — hängt NICHT am Betrachter, auch der Inhaber bekommt für einen geschützten
  Stream kein Embed (und nie ein Passwortfeld im fremden Rahmen). oEmbed kennt
  `/live/@handle` (60 s Cache); Teilen-Dialog bietet den Code nur bei
  `embeddable`. Doku: `docs/livestreaming.md` → „Einbetten".
- **Mit-Streamer** (`live_stream_collaborators`): wie Video-Collabs mit
  Einladung → Zusage; ohne die könnte sich jeder Stream an einen fremden Kanal
  hängen. Eigene Kanäle sagen automatisch zu.
- **MoQ**: Publish `<base>/<handle>/publish` (MediaMTX-eigene Browserseite);
  **Zusehen ist im LivePlayer integriert** — vendorter Reader aus MediaMTX
  (`apps/web/src/lib/moq/reader.js`, Stand moqt-22 + Spur `catalog`, WebTransport und WebCodecs →
  Canvas, bei Updates gegen das Original diffen). Reihenfolge WHEP → MoQ → HLS; `moqUrl`
  (`<base>/<handle>/moq`) kommt aus `playbackUrls`, Ticket läuft als Bearer im
  MoQ-Handshake mit. HTTPS Pflicht, Port 8892 über TCP **und** UDP, nicht über
  NGINX proxybar. Block in `infra/mediamtx/mediamtx.yml` bewusst auskommentiert.
- **HLS ist kein stiller Fallback für WHIP.** Wer per WHIP sendet, will niedrige
  Latenz; HLS läge 5–10 s hinter dem Chat. `toPublicLiveStream` liefert `hlsUrl`
  deshalb nur, wenn `hlsAllowedFor()` es erlaubt: Ingest ∉ {webrtc, moq} ODER der
  Streamer hat `live_streams.hlsFallback` im Live-Dashboard gesetzt (für Browser
  ohne WHEP). Womit gesendet wird, steht in `live_streams.ingestProtocol` (aus
  MediaMTX' `source.type`, vom 15-s-Reconciler nachgezogen); UNBEKANNT zählt als
  „HLS erlaubt" — lieber ein Fallback zu viel als ein Zuschauer ohne Bild.
  Der Player weicht dann nicht aus (`fallbackOrFail()`), sondern nennt den Grund.
- **Zuschauerzahl ist NICHT `readers.length`** (`services/liveViewers.ts`): Dort
  zählen unsere eigenen ffmpeg-Zugriffe (Standbild/Probe, User-Agent `Lavf/…`),
  längst inaktive HLS-Sessions und jede WHEP-Session einzeln mit — ein einzelner
  Zuschauer erschien so als fünf. Gezählt werden WHEP- und MoQ-Sessions mit
  `state=read` plus HLS-Zuschauer nach Client-IP (bei WebRTC ist IP-Dedup unmöglich: alle
  Anfragen tragen die Adresse des Reverse-Proxys). Gemeinsamer 2-s-Cache, weil
  die Zahl an JEDER Live-Antwort hängt und jeder Zuschauer alle 5 s pollt.
- **Ingest-Messung** (`services/liveHealth.ts`, Studio → Übertragungsqualität):
  Bei WHIP blockiert nichts, wenn Pakete verloren gehen — OBS meldet „0
  ausgelassene Frames", beide `netstat` bleiben sauber, und trotzdem kommt ein
  löchriger Bitstrom an. Einzige Quelle sind die inbound-RTP-Zähler der
  Control-API, verrechnet zu Raten (Ringpuffer IN MEMORY, ~1 h — ein DB-Schreib-
  vorgang alle paar Sekunden für einen Verlauf, den danach niemand ansieht, wäre
  verschwendet). Warnschwellen gehören zur Messung, nicht ins Diagramm.
  `bitstream-unreadable` (MediaMTX liest keine Auflösung aus dem Strom) ist
  bewusst von `packet-loss` getrennt: Für den Zuschauer sieht beides gleich aus
  (kein Bild), die Abhilfe ist gegensätzlich — anderer Encoder statt bessere
  Leitung.
- **Multistreaming** (`services/liveRestream.ts`, Tabelle
  `live_stream_destinations`, Studio-Abschnitt `LiveDestinations.svelte`):
  MediaMTX' `forward` über eine eigene Pfad-Konfiguration je Kanal (Name =
  Handle) per Control-API. Gemessen: anlegen/ändern/löschen trennt den
  laufenden Publisher nicht. Video NIE umkodiert. **Ton-Brücke**
  (`lib/restreamBridge.ts`): NUR bei Opus-Quelle ohne AAC laufen die
  RTMP-Ziele über `_restream/<handle>` — `runOnInit`-ffmpeg auf dem
  MediaMTX-Host liest per RTSP-Loopback, `-c:v copy -c:a aac`; AAC-Quellen
  (OBS) direkt, WHIP/SRT immer direkt. Tonspur unbekannt ⇒ RTMP zurückgehalten
  (sonst Opus an Twitch), `runOnAvailable` gleicht sofort ab. Zugang
  `mt-restream` je Kanal aus APP_SECRET; RTSP fragt erst ohne (401 gewollt).
  Braucht ffmpeg + RTSP auf Loopback; Port über `$RTSP_PORT` (setzt MediaMTX
  ein — eine zweite MediaMTX auf 8554 wird nie getroffen). Schalter
  `liveRestreamAudioBridge`. Schlüssel nie in der URL,
  verschlüsselt im eigenen Feld; private Ziele in Produktion gesperrt (SSRF);
  keine API-Token-Scopes. Per API angelegte Konfigurationen verliert MediaMTX
  beim Neustart → `reconcileRestreams` im 15-s-Reconciler, Abräumen über
  `live_streams.restream_configured`. Admin-Schalter `liveRestreamEnabled`.
  Deshalb gehören eigene MediaMTX-Einstellungen in `pathDefaults`, nicht
  `all_others`. Die Control-API schwärzt Zugangsdaten in Antworten (SRT
  `streamid`/`passphrase`, WHIP-Bearer als `<redacted>`) — `sameForward`
  vergleicht gegen die geschwärzte Form, sonst schriebe der Abgleich alle 15 s.
  `udpReadBufferSize` über `net.core.rmem_max` ⇒ MediaMTX
  startet NICHT (gemessen) — nur mit angehobenem Host-Limit setzen.
- Service `services/liveStreams.ts` + `liveAccess.ts` + `liveCollaborators.ts`,
  Routen `routes/live.ts` (+ `mediamtxInternal.ts`),
  VOD `services/liveRecordings.ts`, FPS/Auflösung via ffprobe `lib/liveProbe.ts`.
  Web: `/live` (Übersicht), `/live/[handle]` (`LivePlayer.svelte`, WHEP→HLS +
  Rechtsklick-Statistik aus getStats), `/studio/live` (Kanal-Picker) →
  `/studio/live/[channelId]` (Key/Ingest/Stats/Browser-Publishing via
  `#lib/webrtc.ts`, Kategorie/Tags), Live-Stream auch auf der Kanalseite eingebettet,
  Home-„Jetzt live"-Sektion + Live-Badge, Studio-„Live gehen"-Button, Admin → Live
  (Kill). „Live"-Nav nur wenn `config.livestreaming`. Doku: `docs/livestreaming.md`,
  Infra: `infra/mediamtx/` + Compose-Profil `live`.

## Livechat (Phase 11, Twitch-Style)

- WebSocket `/api/v1/chat/:streamId` (`@fastify/websocket`), Auth via Cookie oder
  `?token=` (App). Fan-out über Valkey Pub/Sub (`chat:<id>`, `plugins/chat.ts` +
  `chatHub`), Persistenz in `chat_messages` (soft-delete), Join lädt die letzten 50.
- Rollen serverseitig je Nachricht: streamer/admin/moderator/user (Badges +
  deterministische Farbe). `channel_moderators` (per Handle im Studio verwaltet),
  `chat_restrictions` (timeout|ban, kanalweit, 1 aktive/Nutzer).
- Mod-Aktionen über WS UND REST (`/chat/:streamId/mod/*`): delete/timeout/ban/
  unban/clear/slowmode + purge der Nutzer-Nachrichten. Schutz: Streamer/Admins
  unantastbar, Mods nur gegen normale Nutzer; Gesperrte können nicht senden,
  Anonyme nur lesen. Rate-Limit (Bucket 3/1s), max. 500 Zeichen, Slow-Mode 0–120 s,
  Dublettenschutz.
- **Verbindung** (Details `docs/livechat.md`): Der WS-Handler hängt Listener VOR
  dem ersten `await` an (sonst Geister im Hub, verlorene Nachrichten — der Test
  in `chatGuests.test.ts` hält dafür eine Transaktion offen, sonst ist das
  Fenster zu kurz).
  Beitritt schickt nur `member_count`, die Liste kommt auf Anfrage. Im Panel
  hängt die Verbindung an `$derived(streamId)` — das Dashboard ersetzt sein
  `stream` bei jedem Stats-Poll, ein Effekt auf der Prop lief sonst alle 3 s neu
  (E2E `chat-verbindung.mjs`). Reconnect 2 → 30 s gestreut.
- Service `services/chat.ts`, Routen `routes/chat.ts`. Web: `LiveChat.svelte`
  (Panel am Live-Player, Auto-Scroll + Neue-Pille, Emoji-Picker, Reconnect,
  Rich-Text/Links/@Mentions via `chatText`, /me, Antworten, angepinnte Nachricht),
  `ChatModerators.svelte` (Studio). Vite-/Reverse-Proxy muss `/api` als WS
  (`ws: true`) durchreichen. Doku: `docs/livechat.md`.
- **Chat im Vollbild** (YouTube-Verhalten): Vollbild-Element ist die BÜHNE der
  Live-Seite (Player + Chat), nicht der Player — `LivePlayer` bekommt sie als
  `fullscreenTarget` und zeigt dann einen Chat-Schalter in der Steuerleiste.
  Ausblenden = `display:none`, nie aushängen (sonst reißt der WebSocket).
- Instanz-Emotes: Tabelle `emotes` (Admin lädt `:code:`→WebP unter Admin → Emotes,
  `routes/emotes.ts` + `services/emotes.ts`); `GET /api/v1/emotes` öffentlich,
  Rendering in `chatText` + Picker über `#lib/emotes.ts`-Registry.
- **Memberliste** (Twitch-Stil, nach Rolle gruppiert): Präsenz im Hub über zwei
  Valkey-ZSETs je Stream (`chat:presence:*` = angemeldete, `chat:viewers:*` =
  alle Verbindungen), EIN Heartbeat-Timer pro Instanz (30 s), Ablauf > 95 s.
  Liste kommt AUF ANFRAGE (`{type:'members'}`, Panel pollt 15 s), NIE als Push —
  ein Broadcast pro Beitritt/Abgang wäre bei tausenden Zuschauern der teuerste
  Teil des Chats. Rollen gebündelt in 3 Queries (`describeChatMembers`).
  Klick auf einen Namen erwähnt, das Sprechblasen-Symbol flüstert.
- **Flüstern** (`chat_whispers`): geht NIE über den Hub, sondern per
  `hub.sendToUser` gezielt an beide Seiten (instanzübergreifend über den
  Valkey-Kanal `chatuser:<userId>`). Chat-Sperren gelten auch hier (sonst über
  die Memberliste trivial zu umgehen); eigener Drossel-Bucket.
- **Reaktionen** (`chat_message_reactions`, PK Nachricht+Nutzer ⇒ eine je
  Nutzer): feste kleine Emoji-Auswahl. Der Server schickt den FERTIGEN
  Zählstand an alle — Clients dürfen nicht selbst hochrechnen, sonst laufen
  gleichzeitige Klicks auseinander. Eigene Markierung schaltet der Client
  optimistisch (das Ereignis trägt nur Zahlen, nicht „wer").
- **Chat nach Streamende leeren** (`live_streams.clearChatOnEnd`): setzt
  `chat_messages.clearedAt`, NICHT `deletedAt`. `deletedAt` ist eine
  Moderations-Löschung und nähme die Nachricht auch aus dem Chat-Replay —
  also genau der Aufzeichnung, für die `recordVod` eingeschaltet wurde.
- **Gäste-Chat** (`live_streams.anonymousChat`, Schalter im Live-Dashboard unter
  dem Chat, speichert SOFORT): Zuschauer ohne Konto schreiben mit selbst
  gewähltem Namen. Identität `chat_guests` (Token vom SERVER, nur Hash in der DB,
  Browser merkt ihn in `mt_chat_guest`), Autor-Kennung `guest:<id>` überall, wo
  sonst eine Nutzer-ID steht — Moderation läuft dadurch unverändert. Bei JEDER
  Gast-Nachricht frisch geprüft: Schalter an UND Gast darf den Stream sehen
  (`guestMayChat`). Gast-Sperren treffen zusätzlich das Netz (HMAC, IPv6 /64,
  `lib/networkHash.ts`), aber nie Konten; je Netz max. 5 neue Gäste / 10 min.
  `req.ip` wirft unter `injectWS` (Tests haben keinen Socket) — `clientIp()` in
  `routes/chat.ts` fängt das ab. Doku: `docs/livechat.md`, E2E `gaeste-chat.mjs`.
- Chat-Menü (⋮): Zeitstempel/Reaktionen ein-aus (localStorage `mt_chat_prefs`,
  pro Browser wie bei YouTube) + „Chat in neuem Fenster" → `/live/@handle/chat`
  (Layout-`chromeless`); die Live-Seite zeigt dann „Chat wiederherstellen".
- Composer ist EINE Pille: Eingabe + Emote- + Emoji-Knopf teilen einen Rahmen,
  „Senden" ist ein runder Icon-Button daneben.

## Empfehlungen (Shorts-Feed + „Für dich")

- Gemeinsame Ranking-Maschine `rankedFeed()` in `services/videos.ts` für den
  Shorts-Swipe UND die Startseite. Doku: `docs/empfehlungen.md`.
- **Gerankt wird über begrenzte Kandidaten** (`services/feedCandidates.ts`): 800
  neueste, 200 beliebteste (5-min-Cache statt Views-Index — der lockte den
  Planer auf Kanal-/Tag-Seiten in Katalog-Durchläufe), je Profil-Kanal 30, je
  Profil-Kategorie 100, 4 × 40 um zufällige Zeitpunkte (sonst käme älterer
  Bestand nie wieder vor). Vorher lief der Rang mit seinen ~20 Unterabfragen
  über JEDES Video — 100 000 Videos ≈ 1 s „Für dich", so lange stand der
  Server. Kleine Instanzen haben weiter den ganzen Katalog im Ranking. Der
  Abo-Feed wählt den Einstieg nach Dichte (bis 5000 abonnierte Videos der Art
  über `videos_channel_kind_idx`, darüber der Feed-Index).
  `tests/feedScale.test.ts` legt 6000 Videos an, damit diese Wege laufen.
- **Paginierung ist mengenbasiert, nicht positionsbasiert.** `feed_impressions`
  (Service `feedMemory.ts`) merkt sich je (Nutzer, Item), was wann in welcher
  Feed-Sitzung ausgeliefert wurde; Seite k+1 sind die besten Kandidaten, die in
  dieser Sitzung noch nicht dran waren. NIE wieder `OFFSET` + `random()` im
  selben ORDER BY — genau das erzeugte die Duplikate. Client schickt
  `session=` + `page=`, Antwort enthält `session` (Server darf rotieren).
  Sitzungs-Exklusion gilt AUCH beim Wiedereinstieg (Seite 1).
  Ohne `session=` (Einstieg, F5, Pull-to-Refresh) setzt der Server die ZULETZT
  LAUFENDE Sitzung fort (`resumeFeedSession`, je Fläche + Art Video/Short,
  < 2 h) — NICHT stur das Zeitfenster: Je Item gibt es EINE Zeile, die Rotation
  überschreibt `session_id`, und das nächste Neuladen lieferte dann exakt die
  Seite davor. Pull-to-Refresh brachte so nur jedes zweite Mal Neues.
- **Sitzungs-Exklusion = seit Sitzungsbeginn IRGENDWO ausgeliefert**
  (`sessionExclusionSql`: `session_id` ODER `last_served_at >=` Beginn aus der
  ID, `sessionStartedAt`). Shorts-Reihe der Startseite und Swipe-Feed
  überschrieben sich sonst gegenseitig die EINE Zeile je Item → die Reihe kam
  nach jedem Neuladen mit denselben Shorts. Zwei Client-Regeln gehören dazu:
  Links in den Swipe-Feed laden NIE Daten vor (`#lib/swipeFeedLink.ts` — sonst
  liefert jeder Touch auf eine Short-Karte heimlich 24 Shorts aus), und die
  Shorts-Reihe steht in `{#key data.shorts}` (Scroll-Snap rastet sonst auf die
  alte Karte ein, links stünde derselbe Short). Doku: `docs/empfehlungen.md`.
- **AUSGELIEFERT ≠ GESEHEN.** `lastServedAt` steuert nur die Seiten-Disjunktheit;
  erst `lastSeenAt` (gesetzt vom Engagement-Beacon) löst eine Wiedervorlage-Pause
  aus. Sonst verbrennt EIN Feed-Aufruf 24 Shorts, von denen 3 gesehen wurden.
  Leiter: Durchflug < 0,4 s = gar nicht gesehen · Wegwischen < 2 s = 6 h ·
  Player lief nie = 2 h · angeschaut = 24 h · durchgelaufen/Loop = 7 d.
  Pause heißt SPÄTER, nie „nie" — Pass 3 füllt notfalls mit Wiederholungen auf.
- **Gäste** (`listGuestShortsFeed`): kein Profil, kein Server-Gedächtnis →
  Frische-Fenster + Zufall, Ausschlussliste kommt vom Client
  (`#lib/shortsSeen.ts`, localStorage, als `exclude=`). Vorher war der
  Gäste-Feed strikt chronologisch = bei jedem Einstieg identisch.
- **Interessenprofil** `user_interests` (Service `interests.ts`): gewichtete
  Milli-Punkte auf Kanal/Kategorie/Tags, lazy abklingend über 90 Tage (kein
  Cron). Signale: Abo/Like/Complete/View/Skip/Dislike/Ausblenden. Tag-Delta
  nach Spezifität geteilt (`basis*2/(n+1)`). Backfill beim ersten Feed-Aufruf
  (`users.interestsSeededAt`).
- Rang = Interesse + Frische + Beliebtheit − Impressions-/Gesehen-/Reagiert-Malus.
  Sortierung: Rang-FENSTER → Rotation (am längsten nicht gesehen) → Zufall.
  Der Zufall darf nie Relevanz kippen. Danach in TS: Kanal-Vielfalt (max. 2 in
  Folge, max. ein Viertel der Seite je Kanal) + Entdeckungsquote (25 % Shorts /
  15 % Home ohne Profiltreffer).
- **Kanal-Vielfalt muss schon in der KANDIDATENMENGE stecken.** `arrangeFeedPage`
  kann nur verteilen, was drin ist — ein stark gewichteter Kanal belegte sonst
  alle `limit*2+8` Plätze (ohne Kategorie/Tags ist der Kanal das EINZIGE Signal,
  yt-dlp-Import setzt keine Kategorie). `runPass()` lädt deshalb ohne die
  dominanten Kanäle nach und führt beide Läufe wieder zu einer Rangfolge
  zusammen. Dazu ein eigener Deckel für den Kanal-Term (`CHANNEL_SCORE_CAP`
  2500 < `SCORE_CAP` 4000). Aufgegeben wird kandidatenweise (erst beide Regeln,
  dann nur Abstand, dann gar keine) — NIE „ab hier den Rest roh auffüllen".
- Drei Durchgänge, damit eine Seite nie schrumpft: strenge Sperren → nur
  Sitzung → Sitzung rotieren. **Pass 3 rotiert nur für `surface=shorts` auf
  jeder Seite; auf der Startseite NUR auf Seite 1** (sonst leerer Feed beim
  Wiedereinstieg). Ab Seite 2 muss „Für dich" enden dürfen — ein Grid kann
  dasselbe Video nicht zweimal zeigen, der Client filtert die Wiederholung weg,
  der Sentinel bleibt im Bild und der IntersectionObserver lädt endlos nach
  (Skeletons flackern, Liste springt). Clientseitig zusätzlich: bringt eine
  Antwort nichts Neues, wird `nextCursor` auf null gesetzt.
- **Der Swipe-Feed endet nie — auch rechnerisch nicht.** `nextPageCursor()`:
  Startseite darf enden, `surface=shorts` liefert eine nächste Seite, solange
  überhaupt ein Short sichtbar ist (nicht `>= limit` — eine Instanz mit weniger
  Shorts als einer Seite war sonst nach Seite 1 zu Ende). Gilt auch für Gäste.
  Und der CLIENT muss die Wiederholungen ANNEHMEN: eigener `feedKey` je
  Listeneintrag statt der Video-ID als `{#each}`-Key, Filter nur gegen die
  letzten 24 Einträge. Der alte globale ID-Filter verschluckte jede Antwort nach
  der Rotation → `items` wuchs nicht → Nachlade-Effekt in Endlosschleife,
  Nutzer klebte am letzten Short. `loadFailed` wird wieder zurückgenommen
  (3 Versuche + bei jedem Wisch) — sonst beendet ein Netz-Aussetzer den Feed.
- **Kanal-Einstieg spielt den GANZEN Kanal durch** (`channelRunPage`):
  `?channel=<handle>&channelSort=&channelAnchor=&channelCursor=` am
  Feed-Endpunkt (ShortCard setzt sie auf Kanalseiten via `channelScope` +
  `channelSort`). Der Kanal-Teil ist bewusst NICHT gerankt und NICHT
  mengenbasiert, sondern POSITIONSBASIERT: Reihenfolge der Kanalseite
  (`channelSortOrder`, wie `listChannelVideos`) + OFFSET, Start hinter dem
  angetippten Short (`anchorSideSql`), am Listenende Umlauf. Weder Ranking noch
  Sitzungs-/Cooldown-Sperren dürfen hier mitreden — genau daran riss der Lauf
  vorher ab: Wer den Kanal vorher schon im Feed hatte, war nach ~5 Shorts zurück
  im globalen Zufallsfeed, obwohl noch 195 offen waren. Der Server meldet mit
  jeder Antwort `channelCursor` (null = Kanal durch), der Client schickt ihn
  zurück; fehlt er (alte App-Builds), wird er aus der Seitennummer abgeleitet.
  Kein `arrangeFeedPage`, kein Föderiertes dazwischen. Gäste laufen über
  dasselbe `channelRunPage` (ihre localStorage-Ausschlussliste gilt dort NICHT).
  Der `?channel=`-Parameter fällt aus der URL, sobald der Feed den Kanal
  verlassen hat; das NACHLADEN hängt aber am `channelCursor`, nicht am sichtbaren
  Short — sonst beendete ein einzelner Fremd-Treffer auf der Übergangsseite den
  Lauf mitten im Kanal.
- Watch-Seite: Autoplay ist Warteschlange → nächstes Kanal-Video → erste
  Empfehlung (aus einer Liste gestartet: erst die Liste, siehe „Aus Listen
  abspielen"). Den Nachfolger sucht der Server
  (`GET /channels/:handle/videos/next?after=`, `findNextChannelVideo`); vorher
  wurde die erste Seite der Kanalliste geladen und darin gesucht — ab Video 25
  eines Kanals fand sich das laufende Video nicht mehr und der Abspann sprang in
  die Empfehlungen. Hier bewusst OHNE Umlauf (kein Einstiegspunkt bekannt).
- Kanalseite: Sortier-Chips gelten für Videos UND Shorts (`?sort=`); der
  Shorts-Reiter reicht die Sortierung an den Swipe-Feed weiter.
- Client meldet Verweildauer/Loops gebündelt an `POST /api/v1/feed/engagement`
  (`ShortPlayer` liefert `onPlayback`). `playedMs = 0` ⇒ KEIN Skip-Signal
  (Autoplay blockiert/Warnschirm). Ergebnisse werden nie herabgestuft.
- **„Weitere Videos" auf der Watch-Seite** (`listRelatedVideos`) fragt JE ART
  getrennt ab (`relatedOfKind` × 2). Die Seite verteilt das Ergebnis auf zwei
  Flächen — Shorts-Reihe und Liste —, und eine gemeinsame Abfrage füllte auf
  einer Short-lastigen Instanz nur die Reihe: Shorts sind die häufigeren und
  neueren Uploads und verdrängten die Videos restlos aus dem Limit. Gilt für
  ALLE Filter-Chips, nicht nur „Alle". Die REMOTE-Seite (föderiertes Video) hat
  dieselbe rechte Spalte: `listRemoteRelatedVideos`
  (`/subscriptions/remote-videos/:id/related`) — gleicher föderierter Kanal
  zuerst, dann föderiert + lokal gemischt; ohne „Ähnlich" (föderierte Videos
  haben keine Tags). Die lokalen Teile laufen über dieselbe `relatedOfKind`
  mit einem Ausgangspunkt ohne Kanal (`channelId: ''`). Beide Seiten rendern
  über `RelatedVideos.svelte`; föderierte Einträge (`PublicVideo.remote`)
  verlinken auf /remote, das Kartenmenü behandelt sie als föderiert
  (`openCardMenu`: keine Warteschlange, Playlist mit kind 'remote').
- Datenschutz: Verlauf löschen räumt Impressionen mit ab;
  `DELETE /api/v1/users/me/interests` setzt alles zurück (Einstellungen →
  Privatsphäre). Einzige SQL-Dialekt-Stelle: `lib/sqlRandom.ts`.

## Engagement & Playlists

- Likes/Dislikes: `POST /api/v1/videos/:id/reaction` (Toggle-Semantik),
  Kommentare mit einer Antwort-Ebene (`/api/v1/videos/:id/comments`,
  PATCH/DELETE `/api/v1/comments/:id` — Autor/Kanal-Inhaber/Admin dürfen
  löschen). Kommentar-Reaktion `POST /comments/:id/reaction` schaltet ebenfalls
  um; `toggle:false` SETZT nur (Liken-Knopf in Push-Nachrichten, der den Stand
  nicht kennt). Denormalisierte Zähler auf videos (likesCount/dislikesCount/
  commentsCount). UI: Like-Pille + CommentSection auf der Watch-Seite,
  Like/Teilen im Shorts-Feed.
- Playlists: `playlists`/`playlist_items`, Sichtbarkeit public/unlisted/
  private (Teilen über Link), private Videos anderer werden in fremden
  Ansichten ausgefiltert. API unter `/api/v1/playlists*`.
- **Aus Listen abspielen** (Playlist, „Später ansehen", Tag-Seite, Suche —
  `#lib/playContext.ts`, Doku `docs/listen-wiedergabe.md`): Die Liste reist als
  URL-Parameter mit (`?list=<id>` bzw. `list=watch-later`, `?tag=`,
  `?search=<Query-String der Suchseite>`), die Karten nehmen sie als
  `context`-Prop. Dann folgen Autoplay, ⏭ und ⏮ der LISTE — vor der
  Warteschlange (die kann Tage alt sein), erst nach dem letzten Eintrag gilt
  wieder Kanal → Empfehlung; Panel `PlayListPanel` oben rechts (schmal/Kino
  eingeklappt unter der Aktionszeile, per CSS statt `wide`, sonst springt das
  Server-Bild), ✕ verlässt die Liste. Watch-Seite spielt nur Videos, Shorts
  laufen im Swipe-Feed: Der Loader baut dort den Lauf (ab dem Short, Umlauf wie
  beim Kanal), der normale Feed kommt erst dahinter (Seitenzählung ab 0 — nichts
  wird ausgeliefert, bevor es dran ist); verlässt der Feed die Liste, fällt der
  Parameter aus der URL. Listen kommen über die normalen Endpunkte mit den
  Rechten des Betrachters, im SSR bewusst schlank (`PlayItem`), Cache NUR im
  Browser — auf dem Server teilen sich alle Anfragen ein Modul. Tag-Listen
  seitenweise (`type=video|short`), jede Seite nur einmal automatisch nachladen.
- Benachrichtigungen: Tabelle `notifications` (Migration 0014), Typen
  new-video/video-comment/comment-reply/live/vod-ready (Live = Kanal geht live →
  Abonnenten, 30-min-Cooldown; vod-ready = Aufnahme fertig → Kanal-Inhaber);
  `videos.followersNotifiedAt` +
  `follows.notifyLevel` ('all'|'personalized'|'none', Default personalized).
  Trigger: Runner-complete, updateVideo (ready→public), Maintenance-Watchdog
  (geplante Veröffentlichungen), createComment. API `/api/v1/notifications`
  (+ unread-count, read-all); Glocken-Level via
  `PATCH /api/v1/subscriptions/channel/:id` { notifyLevel }. Web:
  Topbar-Glocke (Badge, 60-s-Polling, Dropdown/Bottom-Sheet, read-all beim
  Öffnen), SubscribeButton mit Glocken-Dropdown (Alle/Personalisiert/Keine/
  Abo beenden). Shorts-Benachrichtigungen öffnen `/shorts?start=`.
  **Push-Payload** (`services/push.ts`, Web-Push, UnifiedPush, FCM-Data als
  Strings): `{ kind, title, body, url, image?, notificationId?, commentId?, readLabel?, likeLabel? }`
  (die Labels = Knopftexte in der Sprache des Empfängers, für den Service Worker),
  `kind` = new-video|new-short|live|comment|mention|vod-ready|collab (die native
  App hat je Art einen Android-Benachrichtigungskanal). `image` = ABSOLUTE URL
  des Vorschaubilds (`videoPushImage`), nur bei öffentlichen, fertigen, nicht
  sensiblen Videos, die auch ein Gast sähe — kein Medien-Token an fremde
  Gateways, und die ID eines nicht gelisteten Videos wäre sein Direktlink. Zu
  lange Nachrichten kürzt `fitPushMessage` bytegenau (Text → Titel → Bild weg);
  früher wurde das JSON abgeschnitten und kam kaputt an.
- Emojis: Twemoji-Grafiken (Paket `@twemoji/api`, CDN-SVGs) — auf jedem OS
  identisch. `#lib/emoji.ts` (Rendern via `emojiText`/`chatText`/`descriptionText`,
  XSS-sicher über textContent), `EmojiPicker.svelte` (fixed-Popover, wählt
  Öffnungsrichtung nach Viewport-Platz); Styling `img.mt-emoji` in app.css.
- **Twemoji-Dateinamen**: der Variantenselektor `U+FE0F` muss RAUS, außer bei
  ZWJ-Sequenzen (`1f3f3-fe0f-200d-1f308.svg` behält ihn). `twemoji.parse` macht
  das intern; `emojiUrl()` muss es selbst tun — sonst liefert der Picker für
  ❤️ ✌️ ☀️ ⚠️ … 404-Bilder.
- **Palette ist generiert**: `apps/web/src/lib/emojiData.ts` (~1900 Emojis,
  Unicode-Reihenfolge, deutsche + englische CLDR-Suchbegriffe) kommt aus
  `node scripts/gen-emoji-data.mjs` (braucht Netz, prüft JEDEN Eintrag gegen das
  CDN → keine kaputten Bilder). Nicht von Hand ändern.
- Die Palette (~65 kB gzip) wird NICHT statisch importiert: `#lib/emoji.ts`
  steckt im Haupt-Bundle (jede Chat-/Kommentarzeile), die Palette holt
  `#lib/emojiPalette.svelte.ts` per `loadEmojiPalette()` erst beim Öffnen des
  Pickers bzw. beim ersten `:name`. Runes-Modul, damit `$derived` nachzieht.
- Light-Mode: `html.light`-Variablen-Overrides (Toggle in der Topbar,
  localStorage `mt_theme`). Nur die PLAYER (Player/ShortPlayer) behalten den
  `theme-dark`-Scope; der Shorts-FEED folgt dem Theme (Light = heller
  Hintergrund wie YT, Rail mit Token-Klassen; die Overlay-Rail im Video
  bleibt bg-black/50 + text-white).
- UI-Bausteine: `use:tooltip` (Singleton-Theme-Tooltip), Toasts mit Icon +
  Schließen-Button, `LoginPrompt` für Gäste-Seiten, Player merkt Lautstärke
  global + Position pro Video (localStorage); Shorts-Feed merkt Mute+Volume
  (`mt_shorts_muted`/`mt_shorts_volume`, Autoplay-Fallback auf stumm).
- Karten-Menü (`CardMenu` — 3-Punkte, Rechtsklick-Popover UND Bottom-Sheet)
  zeigt bei EIGENEN Inhalten zuoberst „Bearbeiten" → `/studio/videos/<id>`;
  im Shorts-Swipe steht derselbe Eintrag im eigenen ⋮-Menü. Welche Kanäle der
  Nutzer bearbeiten darf, hält `#lib/myChannels.svelte` (einmal
  `/channels/mine`, geladen im Layout sobald jemand angemeldet ist — Gäste lösen
  keinen Request aus; Abmelden verwirft die Liste).
- Navigation: Sidebar ist IMMER die Mini-Variante (w-20); der Topbar-Hamburger
  öffnet auf allen Größen `Drawer.svelte` (YT-Stil: Hauptnav, Abo-Kanalliste,
  „Mein Bereich", Admin-Link). Topbar-Nutzermenü ist < sm ein Bottom-Sheet mit
  Swipe-down-Dismiss.
- Horizontale Reihen (Shorts/Abo-Kanäle) über `HorizontalScroller.svelte`:
  Pfeil-Buttons statt Scrollbalken, Scroll-Snap, blättert kartenweise. Mit
  `fit`-Prop füllen Karten die Reihe exakt (Container-Queries, `--cols`);
  direkte Kinder dann ohne eigene Breite (ShortCard: `fluid`-Prop).
- Shorts-Feed: Aktionsleiste < lg als Overlay im Video (bg-black/50), ab lg
  außen (bg-white/10, feste Video-Kontext-Farben — nie Theme-Tokens auf dem
  dunklen Feed). Abonnieren-Pille im Info-Overlay.
- Watch: Container max-w 1900px, Player-Spalte höhenbegrenzt
  (`(100dvh-10rem)*16/9`), Kinomodus ohne Breitenlimit (max-h + Letterboxing).
- Bild-Cropping (`ImageCropUpload`): Zentrierung erst nach `image.$ready`
  (Cropper v2), sonst sitzt das Bild versetzt.

## Befehle

```bash
docker compose -f docker-compose.dev.yml up -d   # Valkey starten
pnpm install
pnpm dev          # Server (3000) + Web (5173) parallel; Vite proxied /api → :3000
pnpm build        # Type-Checks + Web-Produktionsbuild
pnpm lint         # ESLint (flat config, Root)
pnpm check        # svelte-check (Web) — bricht bei jeder Warnung ab
pnpm e2e          # Browser-Tests (e2e/): eigene Wegwerf-Instanz mit Docker-Valkey, API,
                  # Web-Build, Proxy wie Caddy (WebSockets!) und Testdaten;
                  # --skip-build, Filter per Dateiname (pnpm e2e csp)
pnpm db:generate  # Drizzle-Migration aus Schema erzeugen
pnpm db:migrate   # Migrationen anwenden
```

Health-Check: `GET http://localhost:3000/api/v1/healthz` → `{ status, db, redis }`.
Metriken: `GET /metrics` am API-Port, nur mit Env `METRICS_TOKEN` als Bearer
(`docs/metriken.md`). Routen-Label ist die VORLAGE (`req.routeOptions.url`), nie die
URL; Momentwerte aus der DB nur über Indizes, der Bestand 5 min gecacht (libsql
blockiert den Haupt-Thread). Bewusst ohne prom-client (abgekündigt, zieht
`@opentelemetry/api` in Kit/tus).

## Android-App (Phase 8, nativ) — Doku: `docs/mobile.md`

- `apps/android`: Kotlin + Jetpack Compose, Material 3 Expressive (1.5 aus
  der BOM) mit Material You, Navigation 3, Media3, OkHttp 5, Coil 3,
  DataStore, WorkManager. Eigenes Gradle-Projekt, NICHT im pnpm-Workspace.
  Aufbau und Einstellungen wie die Schwester-App MeshUp. Ein APK für Handy,
  Tablet und Fernseher; minSdk 28, targetSdk 37. Befehle in `apps/android`:
  `./gradlew :app:assembleDebug | installDebug | testDebugUnitTest | lintDebug`
  (Lint-Fehler brechen ab). Ein Gradle-Lauf braucht 2–3 GB Heap — parallele
  Builds nur mit Blick auf den freien RAM.
- **Ersetzt die Capacitor-App** (`apps/mobile`, entfernt): gleiche
  applicationId `eu.threedns.meshtube`, gleicher Schlüssel (Secrets
  `RELEASE_*`, lokal `keystore.properties`), höherer versionCode (CI: Minuten
  seit 1.1.2024, lokal Commit-Anzahl; die alte trug 1). `LegacyMigration`
  übernimmt Instanz + Token aus den SharedPreferences `meshtube_push`, die die
  alte App für ihre Push-Knöpfe spiegelte, einmalig (Merker, sonst machte ein
  Import ein späteres Abmelden rückgängig), und löscht die WebView-Reste.
- **Update in der App** (Port aus MeshUp, `update/AppUpdater.kt`): Nightly-CI
  `.gitea/workflows/nightly-android.yml` (startet bei jedem Push auf `main`, der
  `apps/android/` berührt) hängt `meshtube-nightly.apk` (+ `.gz`,
  Baseline-Profil-`.dm`) und ZULETZT `meshtube-nightly.json` (versionCode,
  sha256, `signer`, …) ans Release `nightly`. Die App prüft Größe, SHA-256,
  Paket und SIGNATUR und installiert per PackageInstaller; automatisch nur im
  WLAN, im Hintergrund, wenn nichts spielt und kein Upload läuft. Name des
  Assets wie früher — Download-Links in README/`appDownload.ts` bleiben.
- **EIN Player** (`PlayerManager`, ein ExoPlayer) für Watch, Miniplayer,
  Bild-im-Bild, Medien-Benachrichtigung (`PlaybackService`) und Live; nur der
  Shorts-Feed hat einen eigenen Pool. Scheitert ein Decoder
  (DECODING_FAILED/DECODER_INIT_FAILED), sperrt `blockFailedDecoder` ihn und
  bereitet neu vor — der Emulator-H.264-Decoder fiel so regelmäßig aus (auch
  wenn ein anderer Player ihn schon gesperrt hat: die Shorts-Player scheitern
  gleichzeitig). **Hängt** ein Decoder (Thread blockiert oder nie ein Bild —
  ExoPlayer gibt nie auf, und danach hingen ALLE Videos bis zum App-Neustart),
  sperrt `startStallWatch` ihn und baut einen NEUEN ExoPlayer
  (`rebuildPlayer`): `manager.player` daher nie festhalten, Listener-Effekte
  mit dem Player als Schlüssel, bleibende Listener über `addSharedListener`
  (Details `docs/mobile.md`). **Bildausgabe gehört der großen Fläche**: Watch/Live melden
  sich per `VideoOutputHost` an, solange eine da ist, bleibt der Miniplayer
  aus. Sonst schaltete sich während der Übergangsanimation der Miniplayer der
  vorigen Seite ein, nahm die Ausgabe und gab sie beim Verschwinden ab — auf
  der Watch-Seite stand das erste Bild, der Ton lief. Standardfarben sind die
  der Instanz (MeshTube-Rot), Material You nur wahlweise (`dynamicColor`).
- **Emojis** (`ui/components/emoji/`): Fach wie bei MeshUp (Suche, Zuletzt
  verwendet, Kategorien) und `:name`-Vorschläge in Kommentaren und Live-Chat.
  Daten in `assets/emoji.tsv`, ERZEUGT aus der Web-Palette (`emojiData.ts`) mit
  `node apps/android/scripts/gen-emoji-asset.mjs` — nach jeder Neuerzeugung der
  Web-Palette mitziehen. Die App zeigt System-Emojis (nicht Twemoji) und lässt
  weg, was die Schrift des Geräts nicht kennt.
- **Netz & Zwischenspeicher**: `NetworkMonitor` (Standardnetz online/getaktet/
  Wechsel) → bei Wechsel `connectionPool.evictAll()`, Qualitätsgrenze aller
  Player, Fehlerseiten (`RetryOnReconnect` in `ErrorBox`/`LoadMoreEffect`).
  API-Cache NUR am API-Client (`OfflineCacheInterceptor`: GET einmal
  wiederholen, sonst bzw. offline aus dem Cache, bis 14 Tage; geleert bei
  Konto-/Instanzwechsel). Video-Segmente im `MediaCache` (SimpleCache 300 MB) —
  NICHT Playlists (Token mit Ablauf), Live, `/api/` (Proxy); Schlüssel ohne `t`.
  Caches nie als Ordner löschen (Index!), nur über ihre Schnittstellen.
  `init`-Sammler auf Main.immediate laufen SOFORT: Felder, die sie lesen, müssen
  im Code davor stehen (sonst NPE beim Start).
- **Bearer nur an die eigene Instanz** (`AuthInterceptor`: Instanz- und
  Medien-Host), nie an föderierte Server/CDNs; bewusst anonyme Anfragen tragen
  `NO_AUTH`. Das Live-Ticket setzt der Player je Host. JSON-Bodies über
  `ApiBodyJson`: explizite `null` bleiben (`{ type: null }` nimmt die Reaktion
  zurück), Pflicht-Defaults (`returnToken`) mit `@EncodeDefault`.
- Anmeldung: Passwort mit `returnToken`, SSO im Custom Tab mit
  challenge/verifier (Verifier übersteht den Prozess-Tod), Zahlencode.
  Das **Studio ist nativ** (`ui/studio/`: videos, channels, insights, common
  mit dem Bildzuschnitt; Routen `Studio*` in `Routes.kt`, Deep Links `/studio/…`).
  Verwaltung, Schnitt-Editor, „Short aus Video“ und API-Token
  bleiben WEB — die App öffnet sie angemeldet über `POST /auth/web-session`
  (`AccountManager.browserUrl`). `openBrowser` wählt den Browser ausdrücklich
  (sonst führte ein meshtube.eu-App-Link wieder in die App).
  **Live nativ**: Dashboard `ui/studio/live/`, Live gehen vom Handy
  `ui/live/broadcast/` (WHIP, Kamera+Mikro, Vordergrunddienst camera|microphone),
  WebRTC-Kern `live/webrtc/` (`io.github.webrtc-sdk:android`, EINE Factory/EglBase;
  SDP non-trickle, nur Ticket als Bearer + `NO_AUTH`, DELETE auf `Location`).
  WHEP nur, wo es KEIN HLS gibt (sonst gemeinsamer Player mit Miniplayer/PiP).
  Senden: Codec nach Wahl, H.264 dahinter als Ausweg (VP8 = HLS/Standbild schwarz);
  H.265/AV1 nur mit HARDWARE-Encoder (`HardwareVideoEncoderFactory`, ab Android 10
  `isHardwareAccelerated` — die gemeinsame Fabrik nennt auch Software-AV1). CVO aus
  dem Answer gestrichen, sonst käme Hochkant-Bild quer in HLS/Aufnahme an;
  Ausrichtung während des Sendens gesperrt und `MAINTAIN_RESOLUTION` (Auflösungs-
  wechsel verträgt HLS nicht). Emulator: kein HW-Encoder → VP8 + Hinweis.
  **Kamera = eigener Camera2-Capturer** (`live/webrtc/ZoomCamera.kt`, nicht WebRTCs
  Camera2Capturer — der kennt eine ID ohne Zoom): Zoom über `CONTROL_ZOOM_RATIO`
  (logische Mehrfachkamera, das System wechselt die Linse), sonst über eigene
  Kamera-IDs bzw. Bildausschnitt; Textur-Drehung/Spiegelung wie Camera2Session
  zurücknehmen. Die Vorschau bekommt die Bilder DIREKT, nicht über die
  VideoSource — WebRTC passt die Quelle für ALLE Abnehmer an den Encoder an, die
  Vorschau sprang sonst bei jeder Stufe. Sende-Einstellungen in
  `BroadcastSettingsStore` (je Gerät; gemerkt wird der Wunsch, die Kamera kann
  darunter bleiben). Teilnehmerliste/Flüstern im Chat wie im Web (`members` nur
  auf Anfrage, solange offen). Bild-im-Bild zählt `WebRtcPlayback.playing`
  mit und bekommt für WHEP eine eigene Play/Pause-`RemoteAction` (keine
  MediaSession; `WebRtcPlayback.shown` hängt an der ANSICHT, sonst landete der
  Knopf im PiP eines normalen Videos). R8: `-keep org.jni_zero.**` NEBEN
  `org.webrtc.**` — fehlt es, stürzt NUR der Release-Build beim Laden der
  Bibliothek nativ ab (SIGILL, `ClassNotFoundException: org.jni_zero.JniInit`).
  Emoji-Fach der Sende-Seite: `LiveChatPanel(emoji = …)` von außen — offen
  wächst das Chatblatt wie mit Tastatur. APK nur arm64-v8a/armeabi-v7a/x86_64.
- **Android 17 lokales Netz**: `ACCESS_LOCAL_NETWORK` ist ab targetSdk 37 eine
  Laufzeit-Erlaubnis — Onboarding fragt beim Verbinden, `LocalNetworkGate` vor
  der App für übernommene/entzogene Fälle. Cleartext nur für `10.4.0.2`,
  `localhost`, `10.0.2.2` (`network_security_config.xml`). Dev-Test: Instanz
  `http://10.4.0.2:3000` bzw. im Emulator `http://10.0.2.2:3000`, dazu
  `PUBLIC_BASE_URL` auf eine vom Gerät erreichbare Adresse.
- Push: UnifiedPush hat IMMER Vorrang (Verteiler wählbar unter Einstellungen →
  Benachrichtigungen → „Push-Dienst“); FCM nur ohne bzw. bei streikendem
  Verteiler und nur mit NUTZBAREN Play-Diensten (`GoogleApiAvailabilityLight`,
  nicht bloß „Paket installiert“; `<queries>` für `com.google.android.gms`,
  sonst ist ein nachinstalliertes microG unsichtbar) — ohne sie wird Firebase
  nicht gestartet. Zurück in der App wird neu gewählt, wenn sich Verteiler oder
  Play-Dienste geändert haben (`PushManager.recheck`). Frisch installiertes ntfy
  ist „stopped“ und bekommt KEINE Anmeldung, bis man es einmal öffnet — die
  Einstellungen bieten dann „ntfy öffnen“ an. Abo an
  `POST /api/v1/push/subscriptions` nach jeder Anmeldung und jedem Start, vor
  dem Abmelden wieder weg. Ein Android-Kanal je `kind`, Knöpfe Gelesen/Liken
  ohne App-Start. FCM ohne Google-Services-Plugin (Kennungen aus
  `app/google-services.json` bzw. Secret `GOOGLE_SERVICES_JSON_BASE64`, Start
  von Hand, keine Analytics).
- Upload per tus als WorkManager-Arbeit im Vordergrund (`dataSync`), Teilen an
  MeshTube: Text mit Link → Import, Videodatei → Upload. Deep Links
  (`ui/nav/DeepLinks.kt`) bilden die Web-Pfade ab; App Links nur für
  Inhaltspfade auf meshtube.eu (nicht `/api/` — sonst finge die App den
  SSO-Rücksprung im Browser ab).
- **Leistung** (Details `docs/mobile.md` → „Leistung und Robustheit“): eigene Kanäle
  NUR über `container.myChannels` (nie `api.myChannels()` direkt); Player-Position
  nie im Inhalt lesen, sondern beim Zeichnen (`ProgressLine`); Shorts-Player gehören
  dem ViewModel (`park()` statt `release()` beim Verlassen); Formulare mit
  `SavedStateHandle`; eigenes Baseline-Profil `app/src/main/baseline-prof.txt`.
- Lint-Regeln, an denen der Build scheitert: `StateFlow.value` nie in der
  Komposition (einmal VOR `setContent` lesen oder sammeln), Ressourcen nie über
  `LocalContext` (→ `stringResource`/`LocalResources`). Texte DE + EN in
  `res/values(-de)`, außerhalb von Compose `Strings.get()`.
- **Watch Party** (`party/PartyManager.kt`, app-weit wie der Player, UI `ui/party/`):
  dasselbe Protokoll wie das Web. Abgeglichen wird, solange der Player das
  Party-Video spielt — Watch-Seite, Miniplayer, Hintergrund (`controlling()`); NICHT,
  solange die App beim Verlassen selbst angehalten hat (`PlayerManager.backgroundPaused`
  — sonst ginge das als „Pause“ an alle bzw. der Takt spielte im Hintergrund weiter).
  Videowechsel sind ein ZUSTAND (`pendingMove` mit laufender Nummer): Seiten, die vorher
  offen waren, ziehen um, sobald sie zu sehen sind; ohne Seite lädt der Manager das
  neue Video selbst in den Player (`followInPlayer`). Ein `SharedFlow` ohne Zuhörer
  verlor den Wechsel. Am Fernseher Knopf + Panel mit QR-Einladung, Chat erst nach OK
  schreibbar (`rememberTvTextEntry`). Eigene Eingriffe am Player sind
  ausgeblendet, und Befehle zählen erst, wenn das Element des Players DASSELBE
  Objekt ist wie beim letzten Abgleich (`syncedItem`) — `PlayerManager.play()`
  setzt das neue Element sofort und dreht danach an Tempo/Play, ein Flag aus einem
  `current`-Sammler kam zu spät (Videowechsel schickte „Pause“ an alle). Die
  Party-Seite startet nie selbst (`playWhenReady = false` ab Party-Position).
  Gemerkt in den SharedPreferences `watch_party` (Konto + Instanz), beim Start
  über `GET /parties/:id` fortgesetzt — Android beendet die App im Hintergrund.
  Details: `docs/watch-party.md` → „Android-App“.
- **Cast** (`cast/CastManager.kt`, UI `ui/cast/`): die App ist Fernbedienung wie
  das Web (`docs/cast.md` → „Android-App“). Fernbedienung ersetzt den Player auf
  Watch/Live, ein Video öffnen castet nur beim ERSTEN Öffnen der Seite
  (`WatchViewModel.opened`, nicht „Zurück“), Lautstärketasten über
  `onKeyDown`/`onKeyUp` (`dispatchKeyEvent` ist RestrictedApi).
- **Offline-Videos** (`offline/`, Media3-Downloads, `filesDir/offline`): Der
  gemeinsame Player liest JEDE Anfrage zuerst nur lesend aus dem Offline-Speicher
  (Schlüssel ohne `t` wie der `MediaCache`) und legt gespeicherte Videos per
  `StreamKey` auf die gespeicherte Stufe fest. Eine Media3-Datenbank für alles
  (`MediaDatabase`). Konto-/Instanzwechsel und Abmelden entfernen alles.
- **Fernseher** (`TvSupport`: UI-Modus, sonst FEATURE_LEANBACK →
  `AppContainer.isTv`): Navigationsleiste, Zahlencode-Anmeldung zuerst, kein
  Miniplayer/PiP. Textfelder: Android TV gibt den ersten Fokus selbst ans erste
  Feld, Compose klappte die Tastatur auf, und ↑/↓ kamen nicht mehr heraus —
  JEDES Textfeld bekommt `KeyboardOptions.tvSafe()` (keine Tastatur beim ersten Fokus)
  und `Modifier.tvDpadExit()` aus `ui/components/TvKeyboard.kt`, dazu
  `stateHidden` im Manifest und gezielter erster Fokus. `tvSafe()` hilft NUR beim
  ersten Fokus (gemessen) — wandert das Steuerkreuz später über ein Feld, geht die
  Tastatur trotzdem auf und ↓ landet in ihr. Felder, an denen man beim Blättern
  vorbeikommt (Party-/Live-Chat), sind bis OK schreibgeschützt: `rememberTvTextEntry()`
  → `readOnly = e.readOnly` + `Modifier.tvTextEntry(e)`.

## Fernseher-Modus im Browser — Doku: `docs/android-tv.md`

- Für den Browser eines Smart-TVs bzw. einen Rechner am Fernseher; die native
  App hat ihre eigene TV-Oberfläche (s. o.). Eingeschaltet pro Browser über die
  Einstellung „Fernseher-Oberfläche" (localStorage `mt_tv`, `tv.active` in
  `#lib/tv.svelte.ts`) — eine automatische Erkennung gibt es nicht.
  `theme-init.js` setzt daraus `html.tv` VOR dem ersten Paint.
- Fernseher melden 960×540 dp → md-Layout; `html.tv` in `app.css` ergänzt
  Fokus-Ring, Overscan-Ränder über `--mt-safe-*`, aufklappende Seitenleiste
  und `lg:`-Spalten schon bei 960 px. 540 dp kleinste Breite ⇒ Orientierung
  NIE als Handy behandeln (Hochformat-Zwang = schmaler Streifen).
- Navigation: `#lib/tvNav.ts` (räumlich, eigene statt Chromiums Spatial
  Navigation) + `#lib/tvRemote.ts`. Markup-Stellschrauben `data-tv-skip`,
  `-trap`, `-autofocus`, `-up/down/left/right` (`stop` = Wand, `auto` = hier
  doch die Geometrie), `-hide`. **Eigene Handler für Pfeile/OK am Element oder
  `document` + `preventDefault()`, NIE am `window`** — dort sitzt die
  Navigation und muss als letzte laufen.
- **Was IM Video liegt, findet die Geometrie nicht** (Pause/Ton/⋮ im
  Shorts-Player, Vorschlagsliste unter dem Suchfeld): Ein Kind im Rechteck des
  Elternteils ist weder links noch rechts davon. Solche Gruppen brauchen einen
  festen Verweis (`data-tv-left` → `[data-short-controls]`) und INNEN wieder
  `auto`. Dazu: ↑/↓ blättern im Shorts-Feed nur, solange das Video SELBST
  markiert ist — sonst führt aus der Knopfreihe kein Weg heraus.
- **Abgeschnittener Text ist für die Fernbedienung gesperrt**: Eine eingeklappte
  Beschreibung (`line-clamp` + `overflow:hidden`) trägt `data-tv-skip`. Sonst
  bekommt ein Zeitstempel im verborgenen Teil den Fokus, der Browser scrollt den
  abgeschnittenen Kasten IN SICH, und es sieht aus, als läge Text über Text.
  Ausgeklappt sind Zeitstempel/#hashtags/Links normal anwählbar — mit mehr
  Zeilenabstand und schmalerem Ring (`[data-rich-text]`/`.mt-rich-inline`, im
  Renderer gesetzt; am Absatz bewusst ein data-Attribut, weil Svelte `class`
  bei jeder Zustandsänderung neu schreibt).
- Overlays schließen mit Zurück nur über `registerDismiss` (Zurück kommt als
  `Escape`/`GoBack`/`BrowserBack`). Jedes neue Menü/Dialog:
  `registerDismiss` + `data-tv-trap` bzw. `aria-modal`.
- Chromium-Fallen am Fernseher (im Emulator nachgestellt): Fokus auf ein Textfeld klappt
  die Tastatur auf und fängt das Steuerkreuz ⇒ Felder `readonly` bis OK;
  `DPAD_CENTER` auf editierbaren Feldern kommt nie als keydown an; gehaltene
  Tasten ohne `repeat`-Flag ⇒ Wiederholung am Takt erkennen.
- Player: `tvPrimary` (Watch/Remote) ⇒ CSS-Vollbild beim ersten Abspielen,
  Medientasten; Seitenansicht = eine Kachel (Steuerleiste `data-tv-skip`). Auf
  Fernsehern kein Miniplayer, kein Auto-PiP.
- **Die Fläche gehört dem Video.** Der Watch-Player wird nur so weit gedeckelt,
  dass Titel und Kanalzeile darunter bleiben (`(100dvh - 9rem) * 16/9`, Live
  rechnet genauso) — mit der früheren Grenze (14rem) blieben links und rechts je
  gut 110 px leer und das Video war auf 55 Zoll kaum größer als auf einem
  Laptop. Im Shorts-Feed liegt die Aktionsleiste deshalb NEBEN dem Video
  (`data-short-rail="outside"` statt `"overlay"`, umgeschaltet in `app.css`):
  Hochformat lässt auf 16:9 ohnehin die halbe Fläche frei, dorthin gehören die
  Knöpfe — nicht aufs Bild.
- **Anmelden per Zahlencode** (RFC-8628-artig, Tabelle `device_logins`, nur
  Hash des Geräte-Geheimnisses, 10 min): Der Fernseher zeigt 8 ZIFFERN + QR und
  pollt `/auth/device/token`, bestätigt wird auf `/tv`. Ziffern statt
  Buchstaben, weil die Fernbedienung einen Ziffernblock hat und das Handy dafür
  die Zifferntastatur aufklappt (`inputmode="numeric"`, nach der 8. Ziffer
  läuft die Abfrage von selbst). Der Weg dorthin steht auf JEDEM Gerät:
  Nutzermenü, Drawer und Einstellungen → „Gerät verbinden" (nur wenn NICHT
  selbst Fernseher) — sonst findet ihn niemand. Umgekehrt bietet die
  Anmeldeseite „Mit Zahlencode anmelden": Auch ein Handy darf sich so anmelden,
  bestätigt am schon angemeldeten Gerät. Am Fernseher steht der Code ZUERST,
  dann SSO, dann Benutzername/Passwort. Login und OIDC
  kennen `?next=` (nur eigene relative Pfade, `safeNextPath`).
- Suchfeld am Fernseher: Fokus allein öffnet die Vorschläge NICHT (sie klappten
  sonst beim Durchqueren der Topbar auf und ↑/↓ kamen nicht mehr heraus), erst
  das Tippen; Fokus weg = zu (einen Klick daneben gibt es dort nicht). Escape
  IMMER mit `preventDefault()` — Chromium leert sonst das `type="search"`-Feld,
  und das dabei ausgelöste `input`-Ereignis riss die Liste sofort wieder auf.
  In der offenen Liste gehören ↑/↓ der Fokus-Navigation statt der eigenen
  Markierung, sonst ist das ✕ einer gemerkten Suche nicht anwählbar (→ von der
  Zeile); danach fängt das Suchfeld den Fokus auf, damit die Liste offen bleibt.
  Der Außenklick-Handler ignoriert Ziele, die nicht mehr im Dokument hängen —
  ein Knopf, der sich selbst entfernt, galt sonst als Klick daneben.

## Auf dem Fernseher abspielen (Cast) — Doku: `docs/cast.md`

- YouTube-Verhalten: Handy tippt ein Video an → läuft am Fernseher, das Handy
  wird Fernbedienung (Play/Pause, Spulen, Lautstärke, nächstes, Warteschlange,
  Stop). BILDSCHIRM = jedes Gerät mit Fernseher-Oberfläche (`tv.active`),
  registriert sich per `POST /cast/screens` (ID + Geheimnis im localStorage
  `mt_cast_screen`, in der DB nur SHA-256) und hält `WS /api/v1/cast/screen`
  (erste Nachricht `hello`). STEUERUNG = jedes andere angemeldete Gerät über
  `WS /api/v1/cast/remote/:screenId`. Tabellen `cast_screens`, `cast_links`.
- Wer steuern darf: dasselbe Konto wie am Fernseher angemeldet ('account',
  `cast_screens.userId`, bei jedem Verbinden nachgezogen, nur ≤ 30 Tage still)
  oder per Code gekoppelt ('linked'). Kopplungscode 8 Ziffern, 10 min, EINMAL
  einlösbar, Eingabe auf `/tv` wie der Anmeldecode — beide Code-Räume sind
  überschneidungsfrei. KEIN Auto-Link beim Anmelden am Fernseher (Hotel-TV:
  nach dem Abmelden soll das Handy ihn nicht mehr steuern können).
- Titel/Bilder am Handy löst IMMER der Server mit den Rechten DIESES Handys
  auf (`renderCastState`, `runWithViewer`); der Fernseher meldet nur
  `{kind, id}`. Starten darf das Handy nur, was es selbst sehen darf; der
  Fernseher lädt mit SEINER Sitzung (sonst `NOT_AVAILABLE`). Warnschirm
  (sensibel) des Fernseher-Kontos gilt weiter: Player-Prop `paused` hält auch
  den Autostart zurück, Play vom Handy übergeht ihn nicht (`CONFIRM_ON_TV`).
- Hub `plugins/cast.ts` wie der Chat: lokale Sockets + Valkey Pub/Sub
  (`cast:screen:*`, `cast:ctrl:*`), Online-Markierung `cast:online:<id>` mit
  Compare-and-Delete, EIN Ping-Takt (30 s) für alle Sockets. WS-Handler hängen
  Listener SYNCHRON an und arbeiten in einer Promise-Kette (sonst geht das
  sofortige `hello` verloren). Tests trennen mit `terminate()` (injectWS führt
  den Close-Handshake nicht zu Ende).
- Web: Fernseher `#lib/cast/receiver.svelte.ts` (Player melden sich über
  `registerCastPlayer` an, Befehle strikt nacheinander, HOME = offline,
  `consumeCastAutoplay` → sofort abspielen + Vollbild), Handy
  `#lib/cast/sender.svelte.ts` (`cast`-State, Sitzung in localStorage
  `mt_cast_session`, nur fortgesetzt wenn der Fernseher online ist; endet nach
  45 s Funkstille). UI: `CastButton` (nur wenn es Fernseher gibt),
  `CastPicker`, `CastRemote` (ersetzt den Player auf Watch/Remote/Live),
  `CastMiniBar`, Einstellungen → „Fernseher", TV-Seite `/tv/link`.
  Link-Navigation auf eine Watch-Seite castet automatisch (nicht bei Reload/
  Zurück); Verbinden über die Kopfleiste nimmt das offene Video nur mit, wenn
  am Fernseher nichts läuft (`setCastPageItem`). Aus einer Liste gestartet
  (Playlist/Tag/Suche) reist sie als `list` am `load`-Befehl mit; der Fernseher
  übernimmt nur `list`/`tag`/`search` und lädt die Liste mit SEINER Anmeldung.

## Gemeinsam ansehen (Watch Party) — Doku: `docs/watch-party.md`

- Angemeldete Nutzer schauen synchron — lokale (`/watch`) UND föderierte
  Videos (`/remote`, PeerTube), nur normale, keine Shorts. Start auf Watch-/
  Remote-Seite (`PartyButton`, beginnt am Stand des Gastgebers), Beitritt über
  `/party/<code>` (Code = Geheimnis, 72 Bit; die UUIDv7-ID nicht). Tabellen
  `watch_parties` (Stand; `video_kind` + `video_id` OHNE Fremdschlüssel, damit
  Remote-IDs passen) + `watch_party_members` (nur Mitglieder dürfen den
  WebSocket `/api/v1/parties/:id/ws` öffnen).
- Der Server hält den EINZIGEN Stand: Position zu `positionAt` (+ Tempo, `seq`),
  geschrieben nur bei Befehlen. Clients gleichen die Uhr per ping/pong ab und
  ziehen den Player nach (> 1,2 s spielend / > 0,3 s pausiert → spulen).
  Eigene Befehle übernimmt der Client sofort selbst, sonst zöge ihn der
  Sync-Takt bis zur Antwort zurück. Nutzeraktion vs. Echo des Nachziehens:
  Vergleich mit dem Party-Stand (`partyPlayerEvent`), nicht per Flag.
- Steuern: Gastgeber — oder alle (`controlMode` 'all') — oder alle, solange der
  Gastgeber NICHT verbunden ist (sonst eingefroren). Zuschauer ohne Recht
  dürfen lokal pausieren („hold"), Spulen/Tempo nimmt die Party zurück.
  Videowechsel = Steuernder öffnet per Link ein anderes normales Video
  (nicht Zurück/Vor); Autoplay „nächstes" nur beim Gastgeber.
- Player-Prop `partyVideoId`: kein Autostart, keine gemerkte Position/?t=,
  KEIN Miniplayer beim Verlassen (liefe ungesteuert weiter). Sitzung im
  sessionStorage (Neuladen setzt fort, zweiter Tab tritt nicht bei). Der
  Sprung an die gemerkte Stelle prüft beim AUSFÜHREN erneut `partyVideoId`:
  Beim Wechsel per Link übernimmt die Party erst nach dem Einbinden, der
  Sprung wartet auf die Metadaten — kam er danach, verteilte der Gastgeber ihn
  als Spulen an alle.
- **`untrack`-Pflicht**: `registerPartyPlayer` (Player-Effekt) und `initParty`
  (Layout-Effekt) lesen beim Aufruf Party-Zustand — ohne `untrack` hängt der
  Effekt daran: lokales Pausieren meldete den Player neu an (Pause weg), eine
  gemerkte Party startete nach dem Neuladen in Endlosschleife neu.
- Hub `plugins/watchParty.ts` wie Chat/Cast (Valkey Pub/Sub `party:<id>`);
  Anwesenheit im ZSET `party:presence:<id>` mit Mitglied `<user>:<instanz>` —
  je Instanz, sonst meldete das Trennen eines Tabs den zweiten Tab desselben
  Nutzers auf einer anderen Instanz offline. Chat-Verlauf `party:chat:<id>`.

## API-Token (persönliche Zugriffstoken)

- Bearer `mta_…` (Präfix unterscheidet sie von Session-Token), Hash in
  `api_tokens`. Klartext NUR einmal beim Erzeugen sichtbar. Ein Token erbt die
  Rechte SEINES Nutzers und schneidet sie über Scopes weiter zu — mehr kann er
  nie. Gesperrtes Konto ⇒ alle Token sofort wertlos.
- Scopes: `live:read|write`, `videos:read|write`, `channels:read|write`,
  `upload:write`. UI + kopierbare Beispiele: `/settings/api-tokens`.
  Doku: `docs/api-tokens.md`.
- **DEFAULT-DENY ist der Kern**: Eine Route ist für Token nur erreichbar, wenn
  sie über `config: { apiScopes: [...] }` ausdrücklich zustimmt — sonst
  `403 TOKEN_NOT_ALLOWED` (Hook in `plugins/auth.ts`). Andersherum ginge jeder
  KÜNFTIGE Endpunkt (löschen, übertragen, moderieren, Admin) stillschweigend
  für alle bestehenden Token auf. Die Token-Verwaltung selbst ist bewusst
  gesperrt — sonst verlängerte sich ein entwendeter Token selbst.
- Kanal-Einschränkung wird in `assertChannelEditor` durchgesetzt (gemeinsames
  Nadelöhr aller kanalgebundenen Schreibaktionen); der Token kommt über
  `lib/requestContext.ts` dorthin, damit es keine Route vergessen kann.

## KI-Server (Untertitel, Übersetzung, Vorschläge) — Doku: `docs/ki.md`

- EIN OpenAI-kompatibler Server (Admin → Einstellungen → Medien → KI-Server;
  `aiEnabled`, `aiApiUrl` mit /v1, `aiApiKey` verschlüsselt, `aiChatModel`,
  `aiTranscribeModel`), gemessen gegen 3DNS LLM (Gufo: `qwen3-asr`,
  `qwen4-35b-a3b`). `lib/aiClient.ts` (fetch, kein SDK) + `services/ai.ts`.
- **Untertitel** erzeugt weiter der Runner (er hat ffmpeg): Der Claim eines
  `caption`-Jobs trägt `asr: {url, apiKey, model}`, das geht VOR dem eigenen
  `WHISPER_URL` — der Admin stellt an einer Stelle um. Qwen3-ASR liefert KEINE
  Zeitstempel (`vtt`/`srt` → 400, `verbose_json` mit leeren `segments`): Der
  Runner probiert `vtt` je Server einmal und erkennt sonst in Abschnitten
  (`apps/runner/src/segments.ts`): Pausen aus der gemessenen Lautstärke (Schwelle
  relativ zur Aufnahme, nicht `silencedetect`), 2–10 s, nacheinander mit dem
  Ende des vorigen als `prompt`; Cues an den Pausen IM Abschnitt geteilt
  (`cuesForChunk`: Wortgrenze nach Sprechzeit, bevorzugt hinter Satzzeichen —
  in der Pause steht nichts), höchstens 2 × 42 Zeichen.
- **Sprecherwechsel** (`services/captionSpeakers.ts`, Schalter `aiSpeakerSplit`): Das
  Sprachmodell setzt AUS DEM TEXT Marken (`¶`) — Schätzung, keine Stimmerkennung. Eine
  Zeile zählt nur, wenn sie ohne Marken exakt der Vorlage gleicht; an der Marke wird der
  Cue geteilt (≥ 1 s je Person, sonst Zeilen mit Gedankenstrich). Nur automatische Spuren,
  im Hintergrund nach dem caption-Job; `NOTE meshtube:speakers` in der Datei = erledigt,
  Start/Einschalten reihen den Rest ein (Schlange nur im Arbeitsspeicher).
- **Nachrüsten** (`services/captionBackfill.ts`): Auto-Untertitel gelten auch
  für Vorhandenes — je 10, neueste zuerst, nächster Schub erst ohne offenen
  Untertitel-Job (Einstellungsänderung, Start, `retention`, nach jedem
  Runner-Job). Nie für Videos, die schon einmal einen caption-Job der Sprache
  hatten (kein Ton → kein Kreislauf; gelöschte Spur bleibt gelöscht).
  `claimNextJob` holt caption erst nach Transcode/Import, storyboard zuletzt.
- **Übersetzen** (`POST /videos/:id/captions/translate`) läuft im Hintergrund,
  Stand NUR im Arbeitsspeicher, sichtbar über `/captions/jobs` (`kind`).
  Nummerierte Zeilen hin und zurück — die Zeiten fasst das Modell nie an.
- **Vorschläge** (`POST /videos/:id/ai/suggest`): Titel/Beschreibung/Tags/Kapitel
  aus dem Transkript, geprüft in `normalizeSuggestion`; die Seite füllt nur das
  Formular, gespeichert wird über das normale PATCH.
- Kein `response_format: json_object` (Gufo verlor damit das ß), Nachdenken aus
  (`reasoning_effort: 'none'`, bei 400 ohne). Tests: `tests/ai.test.ts` mit
  einer Server-Attrappe, dazu der Schnitt-Rechner des Runners.

## Markdown in Beschreibungen

- `#lib/markdown.ts` rendert Videos-/Kanal-/Stream-/Playlist-Beschreibungen:
  Überschriften, **fett**, _kursiv_, ~~durchgestrichen~~, `Code` + Codeblöcke,
  Listen, Zitate, Trennlinien, Tabellen, `[Text](URL)`.
- **Handgeschrieben statt marked/DOMPurify**: Der Renderer baut ausschließlich
  Knoten, die er selbst anlegt (textContent/createElement) — er KANN kein HTML
  erzeugen. Damit gibt es keinen Sanitizer, den man falsch konfigurieren
  könnte. Nur `http(s)`-Ziele werden zu Links.
- Die bisherigen Inline-Features laufen darin weiter: Zeitstempel → Sprungknopf
  (`onSeek`, nur ≤ `duration`), `#hashtags` → `/tag/<name>`, @Erwähnungen,
  Emotes, Twemoji. `descriptionText` aus `#lib/emoji` bleibt als Re-Export,
  damit die bestehenden `use:descriptionText`-Stellen unverändert laufen.

## Umgebung / Besonderheiten

- Getestet mit Node 26, pnpm 11. Daten liegen unter `./data/` (gitignored): SQLite-DB + Medien.
- Runner braucht `ffmpeg`/`ffprobe` im PATH (`pnpm --filter @meshtube/runner start`).
- **TypeScript bleibt bewusst auf 6.x**, obwohl 7.x „latest" ist: 7 ist der native
  Go-Port, und `typescript-eslint` lehnt ihn rundheraus ab („does not support TS 7.0"),
  `svelte-check` verlangt dafür eine Doppelinstallation (TS 6 + 7 per npm-Alias) plus
  `--tsgo`-Flag. Ein `pnpm update --latest` ohne Ausnahme zerlegt also `pnpm lint`
  und `svelte-check` — beides prüft `tsc --noEmit` NICHT, das liefe unter 7 weiter.
  Stand Okt. 2026 unverändert: typescript-eslint verlangt `<6.1`, svelte-check und
  SvelteKit 3 `^6`.
- **pnpm 11 hält Releases jünger als einen Tag zurück** (Mindestalter gegen
  Supply-Chain-Angriffe) — `pnpm update` meldet das als WARN und nimmt die
  Vorversion. Nicht per Override umgehen; beim nächsten Update kommen sie mit.
- **ioredis 6 spricht RESP3** (`protocol: 3` ist Default). Die Antwortformen bleiben
  dank `replyMapping: 'legacy'` RESP2-kompatibel — Pipelines, `pmessage` und BullMQ
  laufen unverändert. Wer `replyMapping: 'resp3'` setzt, bekommt Maps als Objekte
  und muss jede Auswertung anfassen. Kleine Typverschärfung: `zrange` nimmt für das
  ENDE der Range kein `number` mehr (`0, '-1'` statt `0, -1`).

## Roadmap-Status

- [x] Phase 0 — Grundgerüst (Monorepo, Fastify, SvelteKit, Valkey, Drizzle, healthz)
- [x] Phase 1 — Auth (lokal + OIDC, erster User = Admin, Avatar-Sync)
- [x] Phase 2 — Kanäle, Upload (tus), Tags, Sichtbarkeit, Cropping
- [x] Phase 3 — Transcoding-Runner (Token, FFMPEG → HLS, Shorts-Erkennung, yt-dlp-Import)
- [x] Phase 4 — Feed, Suche (FTS5), Views, Player, Tag-Seiten (Light-Mode noch offen)
- [x] Phase 5 — Shorts-Feed (Snap-Feed, Overlay-Rail, Likes/Kommentare, Mute-Persist)
- [x] Phase 6 — Admin-Panel (vorgezogen: Runner-UI, Nutzer-/Video-/Kanal-Moderation, Audit-Log)
- [x] Phase 7 — ActivityPub-Föderation (Live-Test gegen echtes PeerTube steht aus)
- [~] Phase 8 — Android-App: native Kotlin/Compose-App (ersetzt Capacitor, Update in der App, Push, Upload, Android TV) FERTIG;
  offen: Test auf echten Geräten (bisher Emulator Telefon + TV), iOS
- [ ] Phase 9 — PostgreSQL + Produktionshärtung
- [x] Phase 10 — Livestreaming via MediaMTX (RTMP/OBS, WebRTC/WHIP+WHEP, MoQ, Stream-Keys) — live-Test gegen echtes MediaMTX steht aus
- [x] Phase 11 — Livechat (Twitch-Style: Mods, Timeout/Ban, Slow-Mode, WebSocket + Valkey Pub/Sub)
