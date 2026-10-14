# MeshTube Mobile-App (Capacitor)

Die App in `apps/mobile` verpackt den SPA-Build der Web-Oberfläche
(`apps/web/build-app`, erzeugt via `pnpm --filter @meshtube/web build:app`) in
eine native Android-App (Capacitor 8). iOS ist vorbereitet, aber noch nicht
generiert (siehe unten).

- **appId / applicationId:** `eu.threedns.meshtube` (der Kotlin-Namespace bleibt
  `eu.dns3.meshtube`), **appName:** MeshTube. Wichtig: `ANDROID_APP_PACKAGE`
  (assetlinks.json) muss der applicationId entsprechen, sonst verifizieren die
  App Links nicht.
- **webDir:** `../web/build-app` (relativ zu `apps/mobile`)
- **androidScheme:** `https` (WebView lädt von `https://localhost` — nötig für
  Crypto/MediaSession & Co.)
- Native Extras: eigenes Capacitor-Plugin `MeshTubeBridge` (Kotlin), Push über
  UnifiedPush oder FCM, Picture-in-Picture, Upload-Foreground-Service, Deep-Link
  `meshtube://auth/…`

## Voraussetzungen

- **Android Studio** (inkl. Android SDK, Platform 36) — oder nur die
  SDK-Kommandozeilentools; `ANDROID_HOME` gesetzt
- **adb** im PATH, Gerät mit aktiviertem USB-Debugging (oder `adb pair` über WLAN)
- **JDK 21** (bringt Android Studio mit; Gradle-Toolchain nutzt Java 21)
- Node ≥ 22 + pnpm (wie im Repo üblich)
- Fürs Erstellen des SDK-Pfads reicht auch `apps/mobile/android/local.properties`
  mit `sdk.dir=/pfad/zum/Android/Sdk` (gitignored)

## Erst-Setup

```bash
pnpm install
pnpm --filter @meshtube/web build:app        # SPA-Build → apps/web/build-app
cd apps/mobile
npx cap sync android                          # kopiert Web-Assets + Plugins
```

Oder in einem Schritt vom Repo-Root:

```bash
pnpm app:sync
```

## Debug-Build & Installation auf dem Gerät

```bash
pnpm app:run                # Root-Shortcut, oder:
cd apps/mobile
npx cap run android         # baut + installiert, fragt nach dem Zielgerät
# alternativ mit Android Studio:
npx cap open android
```

App-Icons/Splash neu generieren (rotes Play-Logo, Splash `#0e0e10`):

```bash
pnpm --filter @meshtube/mobile icons
```

## Instanz-URL wählen (Onboarding)

Die App ist instanz-agnostisch: Beim ersten Start fragt sie nach der
Instanz-URL. Das ist **der API-Server, nicht der Vite-Dev-Server** — für den
lokalen Dev-Betrieb also:

```
http://10.4.0.2:3000
```

(`:5173` ist nur der Vite-Dev-Server für den Live-Reload-Modus unten; die
gebündelte App braucht ihn nicht und lauscht dort ohnehin nur, wenn Vite mit
`--host` gestartet wurde.) Der API-Server muss im LAN erreichbar sein — er
lauscht bereits auf `0.0.0.0:3000`.

**http-Scheme:** Die App läuft unter `http://localhost` (nicht `https://`),
siehe `capacitor.config.ts` (`androidScheme: 'http'`). Grund: Unter
`https://localhost` würde die WebView Bilder/HLS einer nur per **http**
erreichbaren Instanz (Dev-Server im LAN) als „Mixed Content" blockieren.
`http://localhost` bleibt ein Secure Context (localhost-Ausnahme), Crypto/
MediaSession funktionieren also; und von dort sind sowohl http- als auch
https-Instanzen kein Mixed Content. Cleartext-HTTP ist zusätzlich über
`network_security_config.xml` nur für `10.4.0.2`/`localhost` freigegeben.

## Live-Reload gegen den Vite-Dev-Server (LAN)

Der Dev-PC ist im LAN als `10.4.0.2` erreichbar (Vite `:5173`, API `:3000`).

1. Vite muss im LAN lauschen — **`--host` nicht vergessen**:

   ```bash
   pnpm --filter @meshtube/web dev -- --host
   ```

2. In `apps/mobile/capacitor.config.ts` den auskommentierten Dev-Block
   aktivieren (den `server:`-Block ersetzen):

   ```ts
   server: {
     url: 'http://10.4.0.2:5173',
     cleartext: true,
   },
   ```

3. Sync + neu deployen:

   ```bash
   cd apps/mobile && npx cap sync android && npx cap run android
   ```

Die WebView lädt dann die Seite direkt vom Vite-Dev-Server (HMR inklusive);
`/api`-Aufrufe gehen an `10.4.0.2:5173/api` und werden vom Vite-Proxy an den
API-Server weitergereicht. Klartext-HTTP ist über
`android/app/src/main/res/xml/network_security_config.xml` **ausschließlich**
für `10.4.0.2` und `localhost` erlaubt (kein globales cleartext).

Vor Release-/Normal-Builds den Dev-Block wieder auskommentieren und erneut
syncen.

## Android 16/17: Zugriff aufs lokale Netzwerk

Android 16 führte „Local Network Protection“ ein (Opt-in), **ab Android 17 ist
sie für Apps mit targetSdk 37 verpflichtend**: Zugriff auf Adressen im lokalen
Netz (z. B. unser Dev-Server `10.4.0.2`) steht dann hinter der
Runtime-Permission

```
android.permission.ACCESS_LOCAL_NETWORK
```

(Gruppe `NEARBY_DEVICES`). Quelle:
<https://developer.android.com/privacy-and-security/local-network-permission>

Stand der App:

- Die Permission ist im Manifest bereits deklariert.
- Wir targeten aktuell **SDK 36** → auf Android-17-Geräten gilt der _implizite
  Grant_ über `INTERNET`; ein Runtime-Prompt ist noch nicht nötig (und soll
  laut Google bei targetSdk ≤ 36 auch nicht angefragt werden).
- Falls der Zugriff auf `10.4.0.2` auf einem Android-17-Gerät trotzdem
  scheitert (Nutzer kann die Berechtigung manuell entziehen): _Einstellungen →
  Apps → MeshTube → Berechtigungen → „Lokales Netzwerk“_ erlauben. Symptome
  sind TCP-Timeouts bzw. `EPERM`.
- **TODO beim Wechsel auf targetSdk 37:** Runtime-Request einbauen (z. B. als
  weiterer Permission-Alias im `MeshTubeBridge`-Plugin) und vor dem ersten
  Dev-Server-/LAN-Zugriff anfragen.

## Upload im Hintergrund (Foreground-Service)

Damit ein laufender tus-Upload nicht abbricht, wenn die App in den Hintergrund
geht, startet die Web-Seite vor dem Upload den Foreground-Service (Typ
`dataSync`, mit Dauer-Notification, Kanal `meshtube_upload`):

Angeschlossen ist das in `apps/web/src/routes/upload/+page.svelte` über die
Helfer aus `#lib/native.ts` (im Browser No-ops):

```ts
startUploadForeground(`„${file.name}“ wird hochgeladen`); // vor upload.start()
updateUploadForeground(titel, prozent); // aus onProgress, nur bei Prozentwechsel
stopUploadForeground(); // in onSuccess, onError und beim Pausieren
```

- Auf Android 13+ fragt `startUploadForeground` bei Bedarf zuerst die
  `POST_NOTIFICATIONS`-Runtime-Permission an; der Service startet auch bei
  Ablehnung (die Notification ist dann unsichtbar). `updateUploadForeground`
  fragt bewusst NICHT — sonst käme der Dialog bei jedem Prozentschritt.
- **Der Service allein genügt nicht.** Er hält den Prozess am Leben, aber
  Chromium hält bei unsichtbarem Fenster Timer und Netzwerk-Callbacks an — der
  Upload stünde beim Bildschirm-Aus still. Deshalb zählt ein laufender Upload
  (`uploadActive`) in `MeshTubeBridge.isBackgroundPlaybackAllowed()` mit, genau
  wie die Hintergrundwiedergabe: `MeshTubeWebView` meldet dem Unterbau dann
  weiterhin ein sichtbares Fenster.
- `startForegroundService` wirft ab Android 12 aus dem Hintergrund
  (`ForegroundServiceStartNotAllowedException`) — abgefangen, der Upload läuft
  dann eben ohne Service weiter, statt die App mitzureißen.
- Android 15+ deckelt `dataSync` auf 6 h/Tag und ruft `onTimeout` → der Service
  stoppt sich selbst. Eine nach einem Absturz verwaiste Notification räumt die
  Upload-Seite beim nächsten `onMount` weg.

## Media-Notification bei Wiedergabe

Die Android-WebView zeigt die Web-`navigator.mediaSession` NICHT im System —
gespiegelt wird sie von `@capgo/capacitor-media-session` (MediaSessionCompat +
Foreground-Service vom Typ `mediaPlayback`). Gefüttert wird das Plugin in
`Player.svelte` aus `$effect`s (kaltstart-fest); die Fallstricke der Plugin-API
stehen in CLAUDE.md.

**Nur normale Videos melden sich an.** Shorts laufen in Endlosschleife, dort
wäre die Benachrichtigung nur Störung: Der Player-Prop `mediaSession` ist auf
der Wiedergabe-Seite föderierter Videos und im Embed an `!isShort` gekoppelt und
in den Studio-Flächen ganz aus. Der ShortPlayer räumt beim Start zusätzlich eine
verwaiste Session ab — sonst liefe die Benachrichtigung des zuvor gesehenen
Videos weiter und sähe aus, als gehöre sie zum Short.

### Hintergrundwiedergabe (Bildschirm aus)

Chromium hält ein `<video>` an, sobald das Fenster unsichtbar wird — beim
Bildschirm-Aus also sofort. Ohne Gegenmaßnahme stoppte die Wiedergabe genau
dann, wenn nur noch die Benachrichtigung sie steuert; starten ließ sie sich von
dort auch nicht mehr, und ein offenes PiP-Fenster fror ein.

Deshalb:

- `MeshTubeWebView` (Unterklasse von `CapacitorWebView`) meldet dem
  Chromium-Unterbau weiterhin ein sichtbares Fenster, solange
  `MeshTubeBridge.isBackgroundPlaybackAllowed()` gilt.
- Eingehängt über `app/src/main/res/layout/capacitor_bridge_layout_main.xml`,
  das die gleichnamige Layout-Datei aus `@capacitor/android` überschreibt
  (App-Ressourcen haben Vorrang vor Bibliotheks-Ressourcen). **Bei
  Capacitor-Updates prüfen, ob sich das Original geändert hat** — greift der
  Override nicht mehr, läuft die App normal weiter, nur ohne
  Hintergrundwiedergabe.
- Das Flag setzt die Web-Schicht: `nativeSetBackgroundPlayback(true)`, sobald
  der Player die native Session anmeldet, `false` beim Abbau. Es bleibt auch bei
  pausierter Wiedergabe gesetzt — sonst ließe sich aus der Benachrichtigung
  heraus nicht mehr starten.
- Am Leben hält den Prozess der Foreground-Service des Media-Plugins; ohne ihn
  fröre Android die App im Hintergrund ohnehin ein.

## Push über UnifiedPush

Eingebaut ist der UnifiedPush-Connector (`org.unifiedpush.android:connector`,
3.3.3) mit dem Service `MeshTubePushService` + Notification-Kanal `meshtube`.

**Nachrichtenformat** (JSON-Body der Push-Message):

```json
{ "title": "Neues Video", "body": "Kanal XY hat … hochgeladen", "url": "/watch/<id>" }
```

Klartext-Nachrichten (kein JSON) werden als Body mit Titel „MeshTube“
angezeigt. Ein Tap öffnet die App; die `url` landet als Event
`meshtube:push-open` in der WebView.

**Test-Ablauf:**

1. **Distributor-App installieren** — ohne sie gibt es kein UnifiedPush.
   Empfehlung: [ntfy](https://ntfy.sh) (F-Droid/Play). `registerPush()`
   schlägt sonst mit Code `NO_DISTRIBUTOR` fehl.
2. In der App anmelden und Push aktivieren → die Web-Seite ruft
   `MeshTubeBridge.registerPush()`; der Endpoint kommt als
   `meshtube:push-endpoint`-Event und geht an den Server.
3. Server-seitig läuft der Versand im Test über das UnifiedPush-Gateway des
   Betreibers: `https://push-gateway.messenger.3dns.eu/`. Der Server POSTet
   die Nachricht an den gemeldeten Endpoint (Web-Push-kompatibel).
4. Schnelltest ohne Server — direkt an den Endpoint POSTen (Endpoint z. B. per
   `adb logcat -s MeshTubePush` oder aus der Web-UI kopieren):

   ```bash
   curl -d '{"title":"Test","body":"Hallo vom Terminal","url":"/"}' '<endpoint-url>'
   ```

## Push über FCM (Play-Store-Variante)

Neben UnifiedPush gibt es Firebase Cloud Messaging (`MeshTubeFcmService`). Aktiv,
sobald eine `google-services.json` unter `apps/mobile/android/app/` liegt (der
Gradle-Hook wendet dann das `google-services`-Plugin an); ohne sie initialisiert
Firebase nicht und bleibt stumm. `enablePush()` versucht in der App zuerst FCM
(`MeshTubeBridge.registerFcm()` → Token) und fällt bei `NO_FCM` auf UnifiedPush
zurück. Der Endpoint (= FCM-Token bzw. UnifiedPush-URL) trägt jetzt die Art
`kind` (`fcm` | `unifiedpush`), sodass der Server den passenden Versandweg wählt.

Wichtig: Der Server sendet an FCM **ausschließlich data-only** (kein
`notification`-Objekt). Sonst würde das FCM-SDK die Notification im Hintergrund
selbst anzeigen — ohne unseren Tag —, `onMessageReceived` bliebe aus und die
Notification ließe sich später nicht gezielt schließen (Gelesen/Dismiss). Die
Anzeige-, Dismiss- und Aktions-Logik teilen sich beide Wege im `PushNotifier`.

**Firebase einrichten:** Firebase-Projekt anlegen → Android-App mit
`applicationId` `eu.threedns.meshtube` registrieren → `google-services.json`
herunterladen und nach `apps/mobile/android/app/` legen → Build. FCM-Zustellung
setzt auf dem Server einen hinterlegten Service-Account voraus (Admin →
Einstellungen, `fcmServiceAccountJson`).

## Picture-in-Picture (Android)

Läuft ein Video und der Nutzer verlässt die App (Home-Geste), wechselt sie ins
PiP-Fenster (`MainActivity.onUserLeaveHint` → `enterPictureInPictureMode`). Die
Web-Schicht meldet den Wiedergabestatus + das Seitenverhältnis über
`MeshTubeBridge.setPipEnabled({ enabled, aspectW, aspectH })`; im PiP-Modus
setzt das Event `meshtube:pip` die Klasse `html.pip-active`, wodurch der Player
formatfüllend über das App-Chrome gepinnt wird (nur das Video sichtbar).
Voraussetzung im Manifest: `android:supportsPictureInPicture="true"`.

Auf **Fernsehern** gibt es kein automatisches PiP (und keine
Hintergrundwiedergabe) — HOME hält das Video dort an, siehe
[Android TV](android-tv.md).

## Android TV / Google TV

Dasselbe APK läuft auf Fernsehern (Leanback-Launcher, Banner, Fernbedienung,
Anmeldung per Smartphone). Aufbau, Stolperfallen der TV-WebView und Testen im
TV-Emulator: [docs/android-tv.md](android-tv.md).

## Fremde Links gehen in den Browser

In der App landet **jeder Link auf eine fremde Herkunft im System-Browser**,
nicht in der WebView: `MeshTubeBridge.openExternal({ url })` feuert ein
`ACTION_VIEW` (`CATEGORY_BROWSABLE`, `FLAG_ACTIVITY_NEW_TASK`).

Warum das sein muss, zeigt der föderierte Fall („Auf PeerTube ansehen"):

- Die WebView navigiert von der SPA weg und lädt die fremde Seite an ihrer
  Stelle — mitsamt deren eigenem Player.
- Der PiP-Wunsch des zuletzt laufenden Players steht dabei noch. Bei der
  Home-Geste landet also die **fremde** Seite im PiP-Fenster.
- Nach dem Beenden des PiP-Fensters bleibt das Video schwarz: Die SPA samt
  `<video>` wurde längst ersetzt.
- Und ohne Adressleiste und Tabs säße der Nutzer auf der fremden Seite fest.

`openExternal` nimmt deshalb **vor** dem Wechsel `pipAllowed` zurück — der Tap
schickt die App in den Hintergrund, und `onUserLeaveHint` würde sonst noch
schnell ein PiP-Fenster für genau die Seite öffnen, die man gerade verlässt.

Abgefangen wird zentral in [`#lib/externalLinks.ts`](../apps/web/src/lib/externalLinks.ts)
per delegiertem Klick-Handler am `document`. Das ist Absicht: Ein großer Teil
der externen Links entsteht **erst zur Laufzeit** — `chatText`/`descriptionText`
(`#lib/emoji.ts`) bauen aus URLs in Kommentaren, Beschreibungen und
Chat-Nachrichten `<a target="_blank">`. Einzeln umgebaute Links hätten die nie
erfasst.

Als „innen" gelten zwei Herkünfte, die NICHT abgefangen werden:

- `location.origin` (`http://localhost`) — dort liegt die SPA selbst.
- die verbundene Instanz — ihre Watch-Seiten und Medien-URLs sind eigener
  Inhalt. Absolute Links dorthin laufen weiter über den App-Links-Weg
  (`initDeepLinks` → In-App-`goto()`).

Nur `http`/`https` wird durchgereicht. Ein beliebiges Schema hieße, dass eine
fremde Instanz per Link jeden Intent auf dem Gerät auslösen könnte.

Kennt die native Schicht `openExternal` nicht (älterer App-Build), greift der
Handler **nicht** ein und der Link läuft normal weiter — sonst wäre er tot.
Denselben Weg nimmt der Teilen-Dialog (`ShareDialog.openTarget`): `window.open`
öffnet in der WebView kein Fenster, das Share-Ziel liefe ins Leere.

## Teilen an MeshTube (Video-Import)

Die App steht im Android-Teilen-Dialog jeder App, die einen Link teilt
(YouTube, TikTok, Instagram, Browser …). Der geteilte Link landet im
Video-Import — den Rest macht der Runner mit yt-dlp, also funktioniert alles,
was yt-dlp unterstützt.

Ablauf:

1. `AndroidManifest.xml`: Intent-Filter `ACTION_SEND` + `text/plain` auf der
   MainActivity.
2. `MeshTubeBridge.handleIntent()` zieht mit `extractUrl()` die erste
   http(s)-URL aus `EXTRA_TEXT` — geteilte Texte enthalten oft mehr als den
   Link („Schau dir das an: https://… #hashtag"). Danach wird `EXTRA_TEXT`
   entfernt, sonst öffnet jeder App-Wechsel denselben Import erneut.
3. Die URL geht als Event `meshtube:shared-url` bzw. Plugin-Event `sharedUrl`
   raus; für den Kaltstart hält die Bridge sie zusätzlich in
   `consumePendingSharedUrl()` bereit (beim Teilen startet die App erst,
   während der Intent schon da ist).
4. `initSharedUrl()` im Layout navigiert nach `/upload?import=<url>`; die
   Upload-Seite öffnet den Import-Tab und trägt die URL ein.

**Abgeschickt wird bewusst erst per Klick** — so bleibt der Zielkanal
wählbar. Die Query `?import=` funktioniert auch im Web (praktisch als
Lesezeichen oder für Automatisierungen).

### Geteilte Videodatei (statt Link)

Zweiter Intent-Filter: `ACTION_SEND` + `video/*`. Damit steht MeshTube auch im
Teilen-Dialog von Galerie, Messenger und Dateimanager.

1. `MeshTubeBridge.handleIntent()` liest `EXTRA_STREAM` (content-URI) und holt
   über den ContentResolver Anzeigename, Größe und MIME-Typ. Fehlt dem Namen
   eine Endung (Messenger-Caches heißen gern „VID_1234"), wird sie aus dem
   MIME-Typ ergänzt — sonst lehnen Upload-Seite und Server die Datei ab.
2. Payload `{ uri, name, size, mimeType }` als `meshtube:shared-file` /
   Plugin-Event `sharedFile`, für den Kaltstart in `consumePendingSharedFile()`.
3. `initSharedFile()` im Layout legt sie in `#lib/sharedUpload.ts` ab und
   navigiert nach `/upload?shared=1`.
4. Die Upload-Seite macht daraus per `readSharedFile()` ein `File`:
   `Capacitor.convertFileSrc(uri)` mappt die content-URI auf Capacitors lokale
   Route (`_capacitor_content_`), von der aus `fetch` sie liest.

**Die Datei wird NICHT ins App-Verzeichnis kopiert** — bei mehreren GB wäre die
Kopie teurer als der Upload. Stattdessen liest die WebView sie einmal komplett
in einen Blob; ab da ist der Upload unabhängig von der content-URI. Das ist
wichtig, weil das Leserecht aus `ACTION_SEND` in der Regel NICHT persistierbar
ist (die meisten Sender setzen kein `FLAG_GRANT_PERSISTABLE_URI_PERMISSION`)
und mit dem Task endet — es muss also nur den Lesevorgang überleben, nicht den
ganzen Upload.

Grenze: Der Blob belegt vorübergehend zusätzlichen Speicher (Chromium lagert
große Blobs auf Platte aus). Für sehr große Dateien wäre ein nativer
tus-Client der robustere Weg — bisher nicht nötig.

Auch hier gilt: **gestartet wird erst per Klick**, damit der Zielkanal stimmt.
`ACTION_SEND_MULTIPLE` (mehrere Videos auf einmal) ist bewusst nicht dabei.

## Event-Brücke nativ ↔ Web (Vertrag)

Das Kotlin-Plugin `MeshTubeBridge` feuert echte `CustomEvent`s mit `detail`
direkt ins `window` der WebView (per `bridge.eval` —
`triggerWindowJSEvent` von Capacitor erzeugt kein `detail` und wird deshalb
nicht benutzt):

| CustomEvent              | detail                               | Auslöser                                           |
| ------------------------ | ------------------------------------ | -------------------------------------------------- |
| `meshtube:auth-token`    | `{ token: string }`                  | Deep-Link `meshtube://auth/callback?token=…`       |
| `meshtube:push-endpoint` | `{ endpoint: string \| null, kind }` | UnifiedPush-/FCM-Registrierung/-Wechsel/-Abmeldung |
| `meshtube:push-open`     | `{ url: string }`                    | Tap auf eine Push-Notification                     |
| `meshtube:pip`           | `{ active: boolean }`                | Wechsel in/aus Picture-in-Picture                  |
| `meshtube:shared-url`    | `{ url: string }`                    | „Teilen an MeshTube" aus einer anderen App         |
| `meshtube:shared-file`   | `{ uri, name, size, mimeType }`      | geteilte Videodatei (ACTION_SEND, `video/*`)       |

Zusätzlich gehen dieselben Payloads als Capacitor-Plugin-Events (`authToken`,
`pushEndpoint`, `pushOpen`) mit `retainUntilConsumed` raus. **Nicht beide Wege
gleichzeitig abonnieren** (sonst doppelte Events).

Kaltstart: Trifft ein Token/Endpoint ein, bevor die Seite ihre Listener
registriert hat, verpufft das CustomEvent. Abhilfe: beim SPA-Start
`consumePendingAuthToken()` / `getPushEndpoint()` aufrufen — oder die fertige
Helfer-Funktion `initMeshTubeBridge()` aus `apps/mobile/src/bridge.ts`
verwenden (feuert die Werte als CustomEvents nach). Methoden des Plugins:
`registerPush()`, `unregisterPush()`, `getPushEndpoint()`, `registerFcm()`,
`setPipEnabled({ enabled, aspectW?, aspectH? })`, `consumePendingAuthToken()`,
`consumePendingSharedUrl()`, `consumePendingSharedFile()`,
`setBackgroundPlayback({ enabled })`,
`startUploadForeground({ title?, progress? })`,
`updateUploadForeground({ title?, progress? })`, `stopUploadForeground()`.

## iOS (später, auf einem Mac)

Das Projekt ist vorbereitet, aber noch nicht generiert:

```bash
cd apps/mobile
pnpm add -D @capacitor/ios        # Version passend zur @capacitor/core-Major
npx cap add ios                   # erzeugt apps/mobile/ios (braucht Xcode + CocoaPods/SPM)
npx cap sync ios && npx cap open ios
```

Zu beachten: UnifiedPush ist Android-only → für iOS später APNs (z. B. via
`@capacitor/push-notifications`). Deep-Link-Scheme `meshtube` in Xcode unter
_Info → URL Types_ eintragen; Foreground-Upload-Äquivalent ist auf iOS nicht
nötig (Background-URLSession bzw. kurze Hintergrund-Gnadenfrist der WebView).

## Troubleshooting

- **`cap sync` meckert über fehlendes webDir** → `pnpm --filter @meshtube/web build:app`
  ausführen (Platzhalter/Build muss in `apps/web/build-app` liegen).
- **Gerät taucht bei `cap run` nicht auf** → `adb devices` prüfen
  (USB-Debugging bestätigt?).
- **App erreicht den Dev-Server nicht** → Vite mit `--host` gestartet? Firewall
  am PC? Auf Android 17 die Local-Network-Berechtigung prüfen (siehe oben).
- **Keine Push-Notification sichtbar** → Notification-Permission erteilt?
  Distributor-App (ntfy) läuft und ist nicht akkubeschränkt?
