# MeshTube Android-App (nativ, Kotlin)

Die App in `apps/android` ist eine native Android-App: Kotlin, Jetpack Compose,
Material 3 Expressive mit Material You. Sie spricht dieselbe REST-/WebSocket-API
wie die Web-Oberfläche und ist instanz-agnostisch — beim ersten Start wählt man
die Instanz. Aufbau, Einstellungen und Update in der App folgen der Schwester-App
MeshUp.

Sie ersetzt die frühere Capacitor-App (`apps/mobile`, entfernt): gleiche
`applicationId` `eu.threedns.meshtube`, gleicher Signaturschlüssel, höherer
`versionCode` — Android installiert sie als Update darüber, und die Anmeldung
wird übernommen (siehe [Umstieg von der alten App](#umstieg-von-der-alten-app)).

Ein APK für Handy, Tablet und Fernseher (Android TV / Google TV), ab Android 9
(minSdk 28), targetSdk 37.

## Stack

| Bereich     | Bibliothek                                                                                                                                                     |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Oberfläche  | Compose (BOM 2026.12), Material 3 **1.5** (Expressive: `LoadingIndicator`, wellige Fortschrittsanzeigen, `ButtonDefaults.shapes()`, `MotionScheme.expressive`) |
| Navigation  | Navigation 3 (`NavDisplay`, typisierte `NavKey`s in `ui/nav/Routes.kt`)                                                                                        |
| Player      | Media3 1.11 (ExoPlayer + HLS, `MediaSessionService`, `PlayerSurface` aus media3-ui-compose)                                                                    |
| Netz        | OkHttp 5, kotlinx.serialization, Coil 3 (teilt sich den OkHttp-Client)                                                                                         |
| Speicher    | DataStore (Einstellungen, Sitzung, Update-Stand)                                                                                                               |
| Hintergrund | WorkManager (Uploads), Media3-Dienst (Wiedergabe)                                                                                                              |
| Push        | UnifiedPush-Connector 3.3, Firebase Messaging (BoM 35, ohne Google-Services-Plugin)                                                                            |
| Live        | WebRTC `io.github.webrtc-sdk:android` (WHIP senden, WHEP ansehen)                                                                                              |
| Sonstiges   | androidx.browser (Custom Tabs für SSO), zxing (QR am Fernseher)                                                                                                |

Versionen stehen in `apps/android/gradle/libs.versions.toml` (jeweils neueste
stabile Linie; Material 3 kommt seit 1.5 wieder aus der BOM). AGP 9 bringt Kotlin
eingebaut mit, ein eigenes `kotlin-android`-Plugin gibt es nicht.

## Aufbau

```
apps/android/app/src/main/java/eu/threedns/meshtube/
  MeshTubeApp.kt        Application: AppContainer, Coil, Push-Start
  AppContainer.kt       alle Dienste (manuelle DI), LocalContainer für Compose
  MainActivity.kt       EINE Activity: Intents (Deep Links, Teilen, SSO-Rücksprung,
                        Push, Update), Bild-im-Bild, Tor „lokales Netz“, NavDisplay
  data/api/             ApiClient (OkHttp, Fehlerformat, Bearer), Models, MeshTubeApi
  data/account/         AccountManager: Instanz, Anmeldung (Passwort/SSO/Zahlencode),
                        Abmelden, Browser-Übergabe
  data/session/         SessionStore (Instanz + Token), LegacyMigration
  data/settings/        AppSettings (DataStore)
  player/               PlayerManager (EIN gemeinsamer ExoPlayer), VideoPlayer
                        (Compose-Steuerung), MiniPlayer, PlaybackService, PipController
  push/                 PushManager, PushRoute, PushNotifier, Dienste für UP/FCM
  upload/               TusClient, UploadManager, UploadWorker
  update/               AppUpdater (Port aus MeshUp), UpdateReceiver
  ui/<bereich>/         Bildschirme: home, shorts, watch, live, channel, search, tag,
                        library, subscriptions, notifications, comments, upload,
                        onboarding, auth, settings, update
  ui/components/        Karten, Menüs, RichText (Markdown), SettingsKit, Format, TvKeyboard
  ui/theme/             MeshTubeAppTheme (Material You / Akzent der Instanz)
  util/                 Strings (Texte außerhalb von Compose), TvSupport
```

**Regeln, die sich durch die App ziehen:**

- **Ein Player für alles.** `PlayerManager` hält EINEN ExoPlayer; Watch-Seite,
  Miniplayer, Bild-im-Bild, Medien-Benachrichtigung und Live hängen an ihm.
  Wechselt man die Seite, läuft das Video im Miniplayer weiter statt neu zu laden.
  Nur der Shorts-Feed hat einen eigenen kleinen Player-Pool (Vorladen der
  Nachbarn) und pausiert den gemeinsamen Player.
- **Der gemeinsame Player ist ersetzbar.** Ein hängender Hardware-Decoder hält
  den Wiedergabe-Thread fest (oder liefert nie ein Bild) — ExoPlayer gibt dabei
  nie auf, und weil der Decoder zum gemeinsamen Player gehört, hingen danach ALLE
  Videos bis zum Neustart der App. `PlayerManager.startStallWatch` erkennt das
  (Testnachricht an den Wiedergabe-Thread bleibt 6 s unbeantwortet, bzw. 5 s
  Vorrat im Puffer und es geht nicht los; dazu ExoPlayers eigenes
  `ERROR_CODE_TIMEOUT`), sperrt den Decoder (nie den letzten fürs Format) und
  baut einen NEUEN ExoPlayer an derselben Stelle (`rebuildPlayer`). Deshalb:
  `manager.player` nie festhalten — in Compose bei jedem Rendern lesen (es ist
  Zustand, Flächen ziehen um), Effekte mit Listenern am Player als Schlüssel,
  Listener, die bleiben sollen, über `addSharedListener`; die MediaSession zieht
  über `onPlayerReplaced` mit.
- **Das Token geht nur an die eigene Instanz.** `AuthInterceptor` hängt
  `Authorization: Bearer` nur an Anfragen auf die Instanz bzw. ihren Medien-Host —
  nie an föderierte Instanzen, Avatare fremder Server oder CDN-Segmente. Anfragen,
  die bewusst ohne Anmeldung laufen, tragen den Header `NO_AUTH`. Das
  Live-Wiedergabe-Ticket (MediaMTX) setzt der Player je Host.
- **JSON-Bodies mit expliziten `null`.** `ApiBodyJson` schreibt `null` mit
  (`{ "type": null }` nimmt eine Reaktion zurück), lässt aber Defaults weg; was
  immer mitmuss (`returnToken`), trägt `@EncodeDefault`.
- **Texte über Ressourcen**, Deutsch und Englisch (`res/values`, `res/values-de`),
  in Compose `stringResource`/`LocalResources`, außerhalb `Strings.get()`. Die
  App-Sprache ist pro App einstellbar (`locales_config.xml`); der Server bekommt
  sie als `Accept-Language` und antwortet in derselben Sprache.
- **Lint ist streng**: `StateFlow.value` nie in der Komposition lesen
  (`collectAsStateWithLifecycle`, oder einmal VOR `setContent`), Ressourcen nie
  über `LocalContext` holen.

## Voraussetzungen

- JDK 21, Android SDK mit Plattform `android-37.0` (Build-Tools nach AGP-Default)
- `apps/android/local.properties` mit `sdk.dir=…` (gitignored) oder `ANDROID_HOME`
- adb, ein Gerät oder ein Emulator (Telefon- und TV-Image)

## Bauen und installieren

```bash
cd apps/android
./gradlew :app:assembleDebug                 # Debug-APK (applicationId …meshtube.debug)
./gradlew :app:installDebug                  # aufs angeschlossene Gerät
./gradlew :app:testDebugUnitTest             # Unit-Tests (JVM)
./gradlew :app:lintDebug                     # Lint — Fehler brechen ab
./gradlew :app:assembleRelease               # R8 + Baseline-Profil, signiert (s. u.)
```

Das APK enthält die nativen Bibliotheken (WebRTC) für `arm64-v8a`,
`armeabi-v7a` und `x86_64` — 32-Bit-x86 ist bewusst weggelassen (kein aktuelles
Gerät, 12 MB weniger).

Die Debug-Variante hat die Endung `.debug` und liegt NEBEN einer installierten
Nightly. Release-Builds ohne Schlüssel werden mit dem Debug-Key signiert —
installierbar, aber ohne Update über die Nightly.

**Speicher:** Ein Gradle-Lauf mit Compose braucht 2–3 GB Heap
(`gradle.properties`: `-Xmx3g`, Kotlin-Compiler `in-process`). Mehrere Builds
parallel (Worktrees) nur mit Blick auf den freien Arbeitsspeicher.

### Signatur

Quellen in dieser Reihenfolge (`app/build.gradle.kts`):

1. Umgebung `RELEASE_KEYSTORE_PATH`, `RELEASE_STORE_PASSWORD`,
   `RELEASE_KEY_ALIAS`, `RELEASE_KEY_PASSWORD` (so in der CI — dieselben Namen
   wie früher),
2. `apps/android/keystore.properties` (Vorlage `keystore.properties.example`,
   gitignored).

Es MUSS der Schlüssel der bisherigen App sein: Nur dann gilt die neue App als
Update, und `assetlinks.json` (`ANDROID_APP_PACKAGE` /
`ANDROID_APP_FINGERPRINTS` im Server-`.env`) verifiziert die App Links weiter.

### Versionsnummer

- **CI:** `MESHTUBE_VERSION_CODE` = Minuten seit 1.1.2024 (UTC),
  `MESHTUBE_VERSION_NAME` = `nightly-JJJJMMTT-HHMM`. Jeder Lauf ist eine neue,
  größere Version — auch für denselben Commit.
- **Lokal:** Anzahl der Commits (`git rev-list --count HEAD`), Name `dev-<n>`.
- Die alte Capacitor-App trug `versionCode 1`.

## Nightly und Update in der App

`.gitea/workflows/nightly-android.yml` (startet bei jedem Push auf `main`, der
`apps/android/` berührt, sonst von Hand) baut die signierte Release-APK und
hängt an das Release `nightly`:

| Datei                       | Inhalt                                                                                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `meshtube-nightly.apk`      | die APK (Name wie bisher — Download-Links in README und Web bleiben gültig)                                                                   |
| `meshtube-nightly.apk.gz`   | gzip-Fassung, lädt die App bevorzugt                                                                                                          |
| `meshtube-nightly-apiNN.dm` | Dex-Metadaten des Baseline-Profils je Android-Bereich, falls erzeugt                                                                          |
| `meshtube-nightly.json`     | `versionCode`, `versionName`, `commit`, `apk`, `size`, `sha256`, `signer` (SHA-256 des Zertifikats), `date`, `gz`, `dm` — zuletzt hochgeladen |

`update/AppUpdater.kt` (aus MeshUp übernommen):

- Prüft `meshtube-nightly.json` beim Öffnen höchstens alle 15 min, im
  Hintergrund höchstens alle 6 h (abschaltbar), ohne Cookies und mit eigenem
  User-Agent (keine Gerätedaten).
- Lädt mit Fortschritt in den Cache, prüft Größe, SHA-256, Paketname, Version und
  **Signatur** (nur Updates mit dem eigenen Schlüssel) und installiert über eine
  `PackageInstaller`-Session. Fehlt die Erlaubnis „Unbekannte Apps
  installieren“, führt die App dorthin und macht danach weiter.
- **Automatisch installieren** (ab Android 12, sobald MeshTube selbst
  Installationsquelle ist): im WLAN laden und installieren, wenn die App im
  Hintergrund ist, nichts abspielt und kein Upload läuft.
- Hinweis beim Öffnen + Karte auf der Startseite; „Später“ setzt beides aus.
- Einstellungen → Hilfe zeigt Version, Commit und den Stand des Updates.

Zum Testen ohne CI: Umgebungsvariable `MESHTUBE_UPDATE_URL` beim Debug-Build
auf eine eigene JSON zeigen lassen (nur Debug), z. B.
`http://10.0.2.2:8765/meshtube-nightly.json` (Emulator → Rechner).

## Anmeldung

- **Instanz wählen** (Onboarding): Voreinstellung `https://meshtube.eu`, jede
  MeshTube-Instanz geht. `http://` nur für das lokale Netz
  (`network_security_config.xml`: `10.4.0.2`, `localhost`, Emulator-Host
  `10.0.2.2`) — Produktion bleibt https-only, das Token reist in jeder Anfrage.
- **Lokales Netz (Android 17):** `ACCESS_LOCAL_NETWORK` ist ab targetSdk 37 eine
  Laufzeit-Erlaubnis. Das Onboarding fragt beim Verbinden; wer mit einer
  LAN-Instanz aus der alten App kommt oder die Erlaubnis entzogen hat, sieht vor
  der App das Tor `LocalNetworkGate`.
- **Passwort / Registrierung:** `returnToken: true` → `{ user, sessionToken }`,
  danach überall `Authorization: Bearer`.
- **SSO (OIDC):** Custom Tab auf
  `/auth/oidc/login?app=1&challenge=<base64url(sha256(verifier))>`; der Server
  leitet auf `meshtube://auth/callback?code=…` (Fehler `?error=…`), die App löst
  den Code mit dem Verifier über `POST /auth/app/exchange` ein. Der Verifier
  übersteht einen Prozess-Neustart (der Browser kann die App verdrängen).
- **Zahlencode:** wie am Fernseher im Web — 8 Ziffern + QR, bestätigt auf einem
  angemeldeten Gerät (Web `/tv` oder in der App „Gerät verbinden“).
- **Verwaltung, API-Token, Schnitt-Editor** gibt es nur im Web.
  Die App öffnet sie angemeldet im Browser: `POST /auth/web-session {next}` →
  einmaliger Link, der im Browser die Sitzung setzt (`AccountManager.browserUrl`).

## Was die App kann

- **Start:** Feed-Chips (Für dich, Neueste, Abos, Weiterschauen, Kategorien),
  Shorts-, Live- und Fediverse-Reihen; ab Tablet-Breite und am Fernseher mit
  Navigationsleiste statt unterer Leiste.
- **Watch:** eigener Compose-Player (Qualität, Tempo, Untertitel, Doppeltipp
  spulen, Vollbild), Beschreibung mit Markdown/Zeitstempeln/#Tags, Likes,
  Kommentare (Sheet in voller Höhe), Empfehlungen, Autoplay mit Countdown,
  Wiedergabe aus Listen (Playlist, Später ansehen), föderierte Videos
  (`/remote/…`) inkl. Umschalten auf den Medien-Proxy bei CORS-/Netzfehlern.
  Der Player ist immer so breit wie seine Fläche (Hochkant-/4:3-Bild mit
  schwarzem Rand) — sonst stand die Steuerung samt Vollbild-Knopf mitten im
  Schwarz. Ab 840 dp bzw. Tablet quer zweispaltig: Kommentare ersetzen dann
  die Empfehlungen in der rechten Spalte statt als Sheet über dem Video;
  Tablet hochkant zeigt die Empfehlungen in zwei Spalten.
- **Watch Party** (gemeinsam ansehen, Protokoll wie im Web — siehe
  `docs/watch-party.md` → „Android-App“): starten auf der Watch-Seite,
  Einladungslinks `/party/<code>`, Panel mit Mitgliedern, Steuerrecht und Chat,
  Leiste „Zurück zur Party“ über dem Miniplayer; abgeglichen wird auch im
  Miniplayer und im Hintergrund (Videowechsel inklusive), am Fernseher mit
  QR-Einladung; die Party übersteht das Beenden der App.
- **Vorschaubilder beim Spulen**: Beim Ziehen über die Leiste zeigt die Blase
  über dem Daumen die Kachel der Stelle aus dem Bildstreifen des Runners
  (`PublicVideo.storyboard`, geladen über Coil in Originalgröße, erst beim ersten
  Ziehen; gezeichnet als Ausschnitt per Canvas). Die Blase sitzt mit ihrer
  echten Höhe über der Leiste und bleibt am Rand im Bild.
- **Auf dem Fernseher abspielen** (Cast, Protokoll wie im Web — `docs/cast.md` →
  „Android-App“): Cast-Symbol im Player und auf der Live-Seite, sobald es einen
  steuerbaren Fernseher gibt; die Fernbedienung ersetzt dann den Player
  (Leiste, Play/Pause, ±10 s, ⏮/⏭, Lautstärke, Stopp, Warteschlange, „Hier
  ansehen“), die **Lautstärketasten** stellen die Lautstärke am Fernseher. Ein
  Video öffnen schickt es dorthin (nicht „Zurück“), ⋮-Menü „Auf … abspielen“
  und „Zur Warteschlange am Fernseher“, Leiste „Läuft auf …“ über dem
  Miniplayer. Fernseher-Liste unter Einstellungen → Gerät verbinden.
- **Offline-Videos** (`offline/`, Media3-Downloads): „Offline speichern“ in der
  Aktionszeile bzw. im ⋮-Menü mit Wahl der Stufe (1080p … 360p, geschätzte
  Größe), Du → Downloads, Einstellung „nur über WLAN“ (Standard an). Details
  unten unter „Netz und Zwischenspeicher“.
- **Miniplayer, Bild-im-Bild** (automatisch beim Verlassen der App, ab Android 12),
  **Hintergrundwiedergabe** mit Medien-Benachrichtigung (Media3-Session:
  Sperrbildschirm, Bluetooth-Tasten).
- **Shorts:** Swipe-Feed mit Vorladen, Engagement-Meldungen
  (`/feed/engagement`), Kanal-Lauf ab einem Short, Kommentare. Auf breiten
  Querformat-Flächen (Tablet quer, Fernseher; `shortStageWidth`) steht das Video
  als 9:16-Bühne in der Mitte, die Aktionsleiste daneben, Zurück/Ton in den
  Ecken des Videos — Handy quer bleibt beim Vollbild mit Leiste im Bild.
- **Live:** Übersicht, Livestream über HLS — oder per WebRTC (WHEP), wenn ein
  Stream nur so läuft (WHIP ohne HLS-Fallback; dann mit Bild-im-Bild, aber ohne
  Miniplayer) —, Livechat (WebSocket, Emotes, Emoji-Fach, Reaktionen, Antworten,
  Flüstern, Moderation, Gäste-Chat). Antippen der Teilnehmerzahl öffnet die
  Teilnehmerliste wie im Web (nach Rolle gruppiert, alle 15 s aufgefrischt,
  solange sie offen ist): Antippen erwähnt, das Sprechblasen-Symbol flüstert.
- **Live gehen vom Handy** (`ui/live/broadcast/`): Kamera + Mikrofon per WHIP
  wie „Kamera starten“ im Web-Dashboard — Vorschau, Kamera wechseln, Zoom über
  alle Linsen (Stufen wie 0,5 · 1× · 2 · 5 und Pinch), Ton/Bild aus, Chat über
  dem Bild, Verbindungsqualität. Hinter dem Auflösungs-Knopf: Auflösung
  (480p/720p/1080p, soweit die Kamera kann), Bildrate (15–60, nur was die Kamera
  bei der Auflösung fest liefert), Bitrate je Auflösung und Codec — alles je
  Gerät gemerkt, Auflösung/Bildrate/Bitrate auch während des Sendens. Codecs:
  H.264, dazu H.265 und AV1, wenn das Gerät sie in **Hardware** kodiert
  (Software-AV1 schafft kein Live-Bild); kennt MediaMTX den Codec nicht, nimmt
  es H.264. Nicht jeder Zuschauer spielt H.265 (Firefox) bzw. AV1 (Safari) — die
  App sagt es bei der Wahl. Ein Vordergrunddienst (`camera|microphone`,
  Benachrichtigung „Du bist live“) hält beides, solange man kurz die App
  wechselt. Ohne Hardware-Encoder sendet WebRTC VP8 (dann bleiben HLS, Aufnahme
  und Standbild schwarz — die Seite sagt es; der Emulator kann nur VP8).
  Während des Sendens ist die Ausrichtung gesperrt, und die Auflösung bleibt
  die gewählte (WebRTC senkt bei Engpässen Bildrate und Schärfe).
  **Netzwechsel** (WLAN → Mobilfunk, Funkloch) heilt ein **ICE-Restart**
  (`live/webrtc/IceRestart.kt`, gleicher Ablauf wie `#lib/webrtc.ts`): neue
  ICE-Daten per PATCH an die `Location` der Sitzung, die Sitzung bleibt bei
  MediaMTX dieselbe und der Stream online. Auslöser: `NetworkMonitor`, ICE
  FAILED sofort, DISCONNECTED nach 1,5 s; ohne Netz wartet der Restart bis zu
  20 s auf das nächste (pion gibt nach ~30 s auf). Erst wenn er scheitert (404,
  Fehler, kein neues Kandidatenpaar binnen 10 s), folgt der Neuaufbau mit
  frischem Ticket — den überbrückt die 30-s-Gnadenfrist des Servers. Der
  WHEP-Player macht dasselbe. „Stream beenden“ ruft danach
  `POST /live/studio/<channelId>/end`, sonst warteten die Zuschauer 30 s auf
  „geht gleich weiter“.
- **Kanäle** (lokal und föderiert), **Suche** mit Vorschlägen und letzten
  Suchen, **Tag-Seiten**, **Abos** (inkl. Fediverse-Handles), **Bibliothek**
  (Verlauf, Später ansehen, Playlists), **Benachrichtigungen**.
- **Upload** per tus im Hintergrund (WorkManager im Vordergrund, Diensttyp
  `dataSync`, übersteht das Schließen der App) und **Import per Link**.
  Die Liste „Uploads“ merkt sich den Verarbeitungsstand am Server je Eintrag
  (`UploadItem.serverStatus`) — Erledigtes steht beim Öffnen sofort auf
  „Fertig“, gefragt wird nur nach Offenem. „Erledigte entfernen“ und
  „Entfernen“ lassen alles stehen, was der Server noch verarbeitet bzw. der
  Runner noch importiert (`UploadManager.clearable`): Ein Import ist für die
  App sofort „übergeben“, das Herunterladen per yt-dlp läuft erst danach.
- **Teilen an MeshTube:** Text mit Link → Import, Videodatei → Upload.
- **Studio** (`ui/studio/`, Einstieg: Du → Studio, Erstellen-Sheet, Kartenmenü
  „Bearbeiten“, Kanalseite „Bearbeiten“; Deep Links `/studio/…`):
  - Videos (`videos/`): Liste aller bearbeitbaren Videos mit Suche, Filtern,
    Sortierung, Verarbeitungsstand, Speicher-Kontingent und Sammelaktionen;
    Editor mit allen Feldern des Webs (Sichtbarkeit inkl. Kreis, Zeitplan,
    Format, Vorschaubild wählen/hochladen, Untertitel, Mitwirkende).
  - Kanäle (`channels/`): Liste mit Rolle, Kanal-Import, Kanal-Editor (Handle
    mit Prüfung, Avatar/Banner über `common/ImageCropper.kt` – Verschieben,
    Zoomen, am TV per Steuerkreuz), Zielgruppe, Bearbeiter, Sync, Übertragen,
    Löschen; Abonnenten (lokal + föderiert); Zusammenarbeit (Einladungen).
  - Auswertung (`insights/`): Kanal- und Videostatistik mit Zeiträumen und
    eigenem Diagramm (Canvas), Kommentar-Moderation (auch je Kanal:
    `GET /studio/comments?channelId=`).
  - Live-Dashboard (`live/`, Deep Link `/studio/live[/<channelId>]`): Kanalwahl,
    Status mit Standbild und Kennzahlen, Übertragungsqualität (Diagramm),
    Zugangsdaten (RTMP/WHIP, Stream-Key neu erzeugen), Titel/Kategorie/Tags,
    Zugriffsschutz und Kreis, Mit-Streamer, Aufnahme, Chat mit Moderation,
    Multistreaming (`LiveRestreamSection.kt`: Ziele mit Vorlagen, Zustand je
    Ziel), „Stream beenden“ (auch für OBS) und der Hinweis während der
    Gnadenfrist (`reconnecting`).
  - Im Browser bleiben: Schnitt-Editor, „Short aus Video“.
- **Einstellungen** wie bei MeshUp: Konto (Profil, Passwort, gesperrte Kanäle,
  Gerät verbinden), Datenschutz (Suchverlauf, Interessen zurücksetzen),
  Wiedergabe (Autoplay, Qualität WLAN/Mobil, Hintergrund, Bild-im-Bild,
  Fortsetzen, Untertitel), Darstellung (Hell/Dunkel/System, Material You oder
  Akzent der Instanz), Benachrichtigungen, Speicher (Caches, geladene Updates),
  Erweitert (Studio; Verwaltung und API-Token im Browser), Hilfe (Version, Update,
  Quellcode, Rechtliches).

**Bewusst (noch) nicht in der App:**

- MoQ-Wiedergabe (WebTransport) — Livestreams laufen über HLS bzw. WHEP.
- Verwaltung, Schnitt-Editor, API-Token (→ Browser, s. o.).

## Netz und Zwischenspeicher

- `data/NetworkMonitor.kt` beobachtet das Standardnetz (online, getaktet,
  Wechsel). Bei jedem Wechsel (WLAN ↔ Mobil) verwirft die App die ruhenden
  Verbindungen des alten Netzes, die Player übernehmen die passende
  Qualitätsgrenze, und Fehlerseiten bzw. abgebrochenes Nachladen versuchen es von
  selbst erneut.
- **API** (`data/api/OfflineCache.kt`, 20 MB): GET-Abrufe werden nach einem
  Verbindungsfehler einmal wiederholt; geht es dann nicht oder ist das Gerät
  offline, kommt die zuletzt geladene Antwort (bis 14 Tage alt). So bleiben
  Startseite, Kanäle und Videos auch ohne Netz lesbar. Geleert bei Konto- oder
  Instanzwechsel.
- **Videos** (`player/MediaCache.kt`, 300 MB LRU): Segmente aller Player.
  Playlists, Live und der Remote-Proxy laufen vorbei (Token mit Ablauf bzw. sich
  ändernde Inhalte). Ladefehler wiederholt der Player geduldiger (8 Versuche),
  nach einem Netzfehler geht die Wiedergabe von selbst weiter.
- **Bilder**: Coil mit eigenem Disk-Cache.
- **Offline-Videos** (`offline/OfflineVideos.kt`): eine Stufe der HLS-Leiter
  per Media3 `DownloadManager` in einem eigenen `SimpleCache` unter
  `filesDir/offline` (nicht cacheDir — das räumt das System bei Platzmangel),
  ohne Verdrängung; Index und Zwischenspeicher teilen sich EINE Media3-Datenbank
  (`MediaDatabase`). Vordergrunddienst `OfflineDownloadService` (`dataSync`) mit
  Fortschritt, `PlatformScheduler` setzt nach Netzverlust bzw. im WLAN fort.
  Abspielen: Der gemeinsame Player liest JEDE Anfrage zuerst nur lesend aus dem
  Offline-Speicher (`readThrough`, gleicher Schlüssel ohne `t` wie der
  `MediaCache` — ein privates Video trägt bei jedem Abruf einen anderen Token)
  und legt sich für gespeicherte Videos per `StreamKey` auf die gespeicherte
  Stufe fest (ohne Netz wählte er sonst eine, die nicht da ist). Ohne Netz nimmt
  die Watch-Seite die mitgespeicherten Video-Daten (`OfflineMeta` im
  `DownloadRequest.data`). Alles Fertige außer Live: lokale und föderierte
  Videos, auch Shorts (Shorts aus den Downloads öffnen über die Watch-Seite). Der
  Remote-Proxy der Instanz bekommt die Ziel-Adresse (`u`) als Schlüssel — Ablauf und
  Signatur wechseln, und direkt ↔ Proxy kann sich zwischen Speichern und Abspielen
  ändern. Konto- oder Instanzwechsel und Abmelden entfernen alles (Gast →
  Anmeldung nicht) — sonst blieben private Videos des vorigen Kontos liegen.
  Getestet im Emulator: im Flugmodus nach Neustart bis zum Ende abspielbar.
- Einstellungen → Speicher zeigt und leert Bilder, Videos, weitere Caches und
  geladene Updates – jeweils über die Schnittstelle des Caches.

## Leistung und Robustheit

- **Haupt-Thread:** API-Antworten (`ApiClient.request`) und Chat-Nachrichten werden
  abseits des Haupt-Threads dekodiert — die ViewModels rufen auf Main.immediate.
- **Positions-Takt nur beim Zeichnen lesen:** Die dünnen Fortschrittslinien
  (Player bei ausgeblendeter Steuerung, Miniplayer, Shorts) laufen über
  `player/ProgressLine.kt` (`drawBehind`). Im Inhalt gelesen setzte sich der ganze
  Player 4× je Sekunde neu zusammen. Wer nur Format/Größe braucht:
  `rememberPlayerUiState(player, trackPosition = false)`.
- **Watch-Start:** Untertitel und Fortsetzstelle laufen parallel — bei lokalen
  Videos schon gleichzeitig mit `GET /videos/:id` (`WatchViewModel.EarlyStart`).
- **Shorts-Player** gehören dem `ShortsViewModel`: Beim Verlassen des Feeds nur
  `park()` (stop + leeren, Decoder frei, ohne den Haupt-Thread zu blockieren),
  `release()` erst in `onCleared` — vorher blockierte jeder Wechsel Start ↔ Shorts
  bis zu 3 × 500 ms.
- **Baseline-Profil** `app/src/main/baseline-prof.txt`: Start-Pfad als HSP, der
  Rest als HP. AGP löst die Platzhalter vor R8 auf (`expand…ArtProfileWildcards`),
  R8 schreibt die Namen um; Kontrolle nach `assembleRelease` unter
  `build/intermediates/r8_art_profile/`.
- **Eigene Kanäle** nur über `container.myChannels` (`data/MyChannels.kt`): `list`
  für die Oberfläche, `get()` aus dem Stand, `reload()` im Studio und nach
  Änderungen. Nie `api.myChannels()` direkt — vorher fragten 14 Stellen einzeln.
- **WebSockets** (Chat, Party, Cast) verbinden beim Netzwechsel sofort neu. Der
  Chat hält die zuletzt gesendete Nachricht, bis der Server sie zurückschickt, und
  sendet sie nach dem Neuverbinden erneut (nur ≤ 30 s alt, nicht wenn sie schon
  im Verlauf steht) — `send()` ist bei OkHttp auch auf einem halb toten Socket
  „erfolgreich“.
- **Formulare** (Upload, Studio-Editor) überstehen das Beenden der App über den
  `SavedStateHandle` (`createSavedStateHandle()` im `viewModel { }`): Upload per
  `saveable`, der Editor speichert nur Ungespeichertes als JSON.
- **Video melden** (`ui/components/ReportSheet.kt`) im ⋮-Menü jedes lokalen,
  fremden Videos und Shorts — wie der ReportDialog im Web.

## Deep Links

`ui/nav/DeepLinks.kt` bildet Web-Pfade auf Ziele ab — für App Links, Links der
eigenen Instanz in Texten, Push-`url`s und geteilte Texte:

| Pfad                                                                     | Ziel                                  |
| ------------------------------------------------------------------------ | ------------------------------------- |
| `/watch/<id>?t=&list=&comment=`                                          | Watch (Zeitstempel, Liste, Kommentar) |
| `/remote/<id>`                                                           | föderiertes Video                     |
| `/shorts/<id>`, `/shorts?start=`                                         | Shorts-Feed                           |
| `/channel/<handle>`, `/@<handle>`                                        | Kanal                                 |
| `/live`, `/live/@<handle>`                                               | Live-Übersicht / Livestream           |
| `/playlist/<id>`, `/playlist/watch-later`                                | Playlist / Später ansehen             |
| `/tag/<name>`, `/search?q=`                                              | Tag-Seite / Suche                     |
| `/tv?code=`                                                              | Gerät verbinden (QR des Fernsehers)   |
| `/upload?import=`, `/uploads`, `/notifications`, `/history`, `/settings` | entsprechende Seiten                  |

App Links (`autoVerify`) gelten für `meshtube.eu` und nur für Inhaltspfade —
nicht `/api/`, sonst landete der SSO-Rücksprung im Browser in der App. Links
fremder Server öffnet die App im Browser.

## Push

Zwei Wege (`push/PushRoute.kt`):

- **UnifiedPush hat immer Vorrang.** Ist ein Verteiler wie ntfy installiert,
  läuft Push über ihn. Welcher, wählt man unter Einstellungen →
  Benachrichtigungen → „Push-Dienst“ (Auswahl, sobald einer installiert ist;
  mehrere ohne Wahl → „Push-App wählen“, einer allein wird von selbst genommen).
- **FCM nur als Ausweg und nur mit nutzbaren Google-Play-Diensten**
  (`GoogleApiAvailabilityLight` → `SUCCESS`: installiert, eingeschaltet, echt
  signiert, aktuell genug — dass nur das Paket da ist, reicht nicht; microG
  zählt nur mit Signatur-Spoofing). Es springt ein, wenn kein Verteiler
  installiert ist oder der Verteiler die Anmeldung ablehnt; liefert er wieder
  eine Adresse, übernimmt er, und das FCM-Token wird gelöscht. Ohne Play-Dienste
  wird Firebase gar nicht gestartet, ein früheres FCM-Token beim Server
  ausgetragen.
- Beim Zurückkehren in die App prüft sie, ob sich etwas geändert hat (ntfy
  installiert/entfernt, Play-Dienste dazu/weg), und wählt dann neu — nicht erst
  beim nächsten Start. Eine hängende Einrichtung stößt sie dabei erneut an.
- **Frisch installiertes ntfy antwortet nicht**, bis man es einmal geöffnet hat:
  Android stellt Apps im Zustand „stopped“ (nach der Installation oder
  „Beenden erzwingen“) keine Broadcasts zu. Die Einstellungen erkennen das
  (`FLAG_STOPPED`) und bieten „ntfy öffnen“ an.

Die Adresse (Endpoint bzw. FCM-Token) geht nach
jeder Anmeldung und bei jedem Start an `POST /api/v1/push/subscriptions`
(`kind: 'unifiedpush' | 'fcm'`) und wird VOR dem Abmelden dort entfernt — sonst
bekäme das Gerät weiter die Nachrichten des alten Kontos.

- **Format:** `{ kind, title, body, url, image?, notificationId?, commentId?, readLabel?, likeLabel? }`
  (`readLabel`/`likeLabel`: Knopf-Beschriftung in der Sprache des Empfängers — für den
  Service Worker im Browser, der die App-Sprache nicht kennt)
  (FCM: alle Werte als Strings). Je `kind` ein eigener Android-Kanal
  (new-video, new-short, live, comment, mention, vod-ready, collab), `image` als
  großes Bild, Tippen öffnet die `url` in der App.
- **Knöpfe** „Gelesen“ und „Liken“ (`NotificationActionReceiver`) rufen die API
  ohne App-Start; Liken nutzt `toggle: false` (setzt nur).
- Feste Notify-ID + Tag = In-App-ID: doppelte Zustellung ersetzt sich, gelesene
  Benachrichtigungen lassen sich gezielt schließen. Bei offener App erscheint
  nichts, die Glocke zählt.
- **FCM einrichten:** Firebase-Projekt, Android-App mit `eu.threedns.meshtube`
  registrieren, `google-services.json` nach `apps/android/app/` (lokal,
  gitignored) bzw. als Secret `GOOGLE_SERVICES_JSON_BASE64` in die CI. Der Build
  liest daraus nur die Kennungen (kein Google-Services-Plugin, Firebase startet
  von Hand, keine Analytics). Fehlt die Datei, baut die App ohne FCM. Der Server
  sendet nur Daten-Nachrichten und braucht den Service-Account
  (Admin → Einstellungen, `fcmServiceAccountJson`).
- **UnifiedPush testen:** ntfy installieren, in der App anmelden
  (`adb logcat -s MeshTubePush` meldet „Push am Server angemeldet“), den
  Endpoint aus der Server-Tabelle `push_subscriptions` holen und direkt
  hinschicken:

  ```bash
  curl -d '{"kind":"new-video","title":"Test","body":"Hallo","url":"/"}' '<endpoint-url>'
  ```

## Umstieg von der alten App

`data/session/LegacyMigration.kt`, einmal beim ersten Start:

- Die Capacitor-App spiegelte Instanz-URL und Session-Token in die
  SharedPreferences `meshtube_push` (für die Knöpfe ihrer Push-Nachrichten).
  Daraus übernimmt die App die Anmeldung — man ist nach dem Update weiter
  angemeldet. Danach werden die Werte gelöscht, ein Merker verhindert einen
  zweiten Import (sonst machte er ein späteres Abmelden rückgängig).
- Die Reste der WebView (`app_webview`, `cache/WebView`, `app_textures`,
  `app_capacitor`, Capacitor-/Chromium-Preferences) werden entfernt — gern
  50–200 MB.
- Liegt die Instanz im lokalen Netz, fragt das Tor `LocalNetworkGate` nach der
  Erlaubnis (die alte App targetete Android 16 und brauchte sie nicht).

## Fernseher (Android TV / Google TV)

Dasselbe APK (`LEANBACK_LAUNCHER`, Banner `tv_banner`, Touchscreen nicht
Pflicht). `util/TvSupport.kt` erkennt den Fernseher (UI-Modus, sonst
`FEATURE_LEANBACK`), `AppContainer.isTv` schaltet um:

- Navigationsleiste links, größere Kacheln, Fokus-Rahmen; Compose-Fokus über das
  Steuerkreuz, der Player zeigt seine Steuerung bei jeder Taste.
- **Anmeldung per Zahlencode zuerst** (QR + 8 Ziffern), SSO öffnet den
  System-Browser, falls es einen gibt.
- **Textfelder fangen nichts:** Android TV gibt den ersten Fokus selbst ans
  erste Feld, Compose klappte dann die Tastatur auf, und ↑/↓ kamen nicht mehr
  heraus. Deshalb `KeyboardOptions.tvSafe()` (keine Tastatur beim ersten Fokus)
  und `Modifier.tvDpadExit()` (↑/↓ verlassen das Feld) aus
  `ui/components/TvKeyboard.kt` an JEDEM Textfeld, dazu
  `windowSoftInputMode="stateHidden"` und gezielter erster Fokus im Onboarding.
  **`tvSafe()` reicht nur für den ersten Fokus** (gemessen): Wandert das
  Steuerkreuz später über ein Feld, klappt die Tastatur trotzdem auf, und ↓
  landet in ihr. Felder, an denen man beim Blättern vorbeikommt (Party-Chat,
  Live-Chat samt Gastname), sind deshalb bis OK schreibgeschützt:
  `val e = rememberTvTextEntry()` → `readOnly = e.readOnly` +
  `Modifier.tvTextEntry(e)` (OK gibt frei und öffnet die Tastatur, Fokus weg
  sperrt wieder). Reine Formulare (Anmeldung, Studio) haben das nicht.
- Kein Bild-im-Bild und kein Miniplayer am Fernseher.

Der Web-Fernsehermodus (Browser, Cast-Empfänger) ist davon unabhängig:
[docs/android-tv.md](android-tv.md), [docs/cast.md](cast.md).

## Testen gegen eine lokale Instanz

- `pnpm dev` (API auf `0.0.0.0:3000`), in der App als Instanz
  `http://10.4.0.2:3000` (LAN) bzw. im Emulator `http://10.0.2.2:3000`.
- Der Server braucht eine `PUBLIC_BASE_URL`, unter der das GERÄT ihn erreicht
  (Emulator: `http://10.0.2.2:3000`) — absolute Medien-Links und die
  SSO-`redirect_uri` werden daraus gebaut.
- Emulator-Fallen: Der Software-Decoder des Emulators scheitert gelegentlich an
  H.264 — der Player sperrt dann den fehlgeschlagenen Decoder und versucht den
  nächsten (`PlayerManager.blockFailedDecoder`, gilt auch auf echten Geräten mit
  defekten Hardware-Decodern).
- TV-Emulator: AVD mit TV-Image (1080p), Steuerkreuz über
  `adb shell input keyevent DPAD_*`.

## Troubleshooting

- **Update wird nicht angeboten:** Debug-Build (`.debug`) oder mit fremdem
  Schlüssel signiert — Updates gibt es nur für die Release-Signatur.
- **„App nicht installiert“ beim Update über die alte App:** anderer Schlüssel
  als die installierte App. Nur mit dem Nightly-Schlüssel bauen.
- **Instanz im LAN nicht erreichbar:** Erlaubnis „Geräte im lokalen Netzwerk“
  (Android 17) prüfen; `http://` nur für die Hosts aus
  `network_security_config.xml`.
- **Keine Push-Nachrichten:** Benachrichtigungen erlaubt? Verteiler (ntfy)
  installiert und nicht akkubeschränkt, oder FCM eingerichtet? Einstellungen →
  Benachrichtigungen zeigt den aktiven Weg.
- **SSO kehrt nicht zurück:** `PUBLIC_BASE_URL` des Servers prüfen — die
  `redirect_uri` beim OIDC-Provider wird daraus gebaut; zurück in die App geht
  es danach über `meshtube://auth/callback`. Fehler aus dem Rücksprung zeigt die
  Anmeldeseite im Klartext.
