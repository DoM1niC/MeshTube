# Android TV / Google TV

Die Android-App läuft als **dasselbe APK** auch auf Fernsehern. Dort schaltet
die Web-Oberfläche in einen Fernseher-Modus: Bedienung per Fernbedienung
(Steuerkreuz, OK, Zurück, Medientasten), großer Fokus-Ring statt Mauszeiger,
Player im Vollbild. Anmelden geht per Zahlencode am Handy (Code/QR), weil Tippen mit der
Fernbedienung mühsam ist und der OIDC-Login einen Browser bräuchte — den haben
die meisten TV-Geräte nicht.

## Überblick

| Baustein                        | Wo                                                                                                                     |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| TV-Erkennung (nativ)            | `TvSupport.kt` — UI-Modus `TELEVISION` oder `FEATURE_LEANBACK`                                                         |
| Kennzeichen für die Web-Schicht | User-Agent-Zusatz `MeshTubeTV/1`, gesetzt in `MeshTubeBridge.load()` (läuft vor Capacitors `loadWebView`)              |
| `html.tv` vor dem ersten Paint  | `apps/web/static/theme-init.js`                                                                                        |
| Zustand + Einstellung           | `#lib/tv.svelte.ts` (`tv.active`, Einstellungen → „Fernseher-Oberfläche": automatisch/immer/nie, localStorage `mt_tv`) |
| Räumliche Navigation            | `#lib/tvNav.ts` (Geometrie, Fallen, Scroll-Schritte)                                                                   |
| Tasten, Fokusführung            | `#lib/tvRemote.ts` (Steuerkreuz, OK/langes OK, Textfelder, Fallen, Seitenwechsel)                                      |
| Design                          | `app.css`, Abschnitt `html.tv`                                                                                         |
| Anmelden per Zahlencode         | `services/deviceLogins.ts`, `routes/deviceLogin.ts`, `DeviceLogin.svelte`, Seite `/tv`                                 |
| Vom Handy abspielen (Cast)      | `services/cast.ts`, `plugins/cast.ts`, `routes/cast.ts`, `#lib/cast/*`, Seite `/tv/link` — siehe [cast.md](cast.md)    |
| Manifest                        | `LEANBACK_LAUNCHER`, `uses-feature` leanback/touchscreen/faketouch (`required=false`), `android:banner`                |
| Banner                          | `res/drawable-xhdpi/tv_banner.png` (320×180), erzeugt von `pnpm --filter @meshtube/mobile icons`                       |

Im Browser eines Fernsehers (ohne App) lässt sich der Modus über die
Einstellungen einschalten; „Zurück" kommt dort als `Escape`/`GoBack` an und
wird genauso behandelt.

## Bedienung

| Taste                        | Wirkung                                                                                                        |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------- |
| ← ↑ → ↓                      | Fokus in die Richtung (Seitenleiste klappt bei Fokus auf)                                                      |
| OK                           | aktivieren; auf Karten **gedrückt halten** = Kontextmenü                                                       |
| Zurück                       | Menü/Dialog schließen → Vollbild verlassen → vorige Seite; auf der Startseite erst nach oben, dann App beenden |
| Play/Pause, ⏩, ⏪, ⏭, ⏮     | Player (nur der Hauptplayer, `tvPrimary`)                                                                      |
| Menü-Taste (falls vorhanden) | Kontextmenü der markierten Karte                                                                               |

**Player:** In der Seitenansicht ist er EINE Kachel (Steuerleiste per
`data-tv-skip` ausgeklammert); OK startet das Vollbild. Er nimmt dort die
Breite, die der Fernseher hergibt, und wird nur so weit gedeckelt, dass Titel
und Kanalzeile darunter noch ins Bild ragen (`(100dvh - 9rem) * 16 / 9`, die
Live-Seite rechnet genauso) — vorher blieben links und rechts je gut 110 px
leer. Im Vollbild: OK =
Pause, ←/→ = spulen, ↑/↓ = Steuerleiste, aus der Knopfzeile ↓ zurück aufs Bild.
Die Leiste blendet sich nach 5 s aus, der Fokus springt dann aufs Bild zurück.
Das Vollbild ist CSS (`fixed inset-0 z-[55]`), nicht die Fullscreen-API: Die
bräuchte beim automatischen Vollbild nach dem Start eine frische Nutzergeste.
Der Live-Player macht dasselbe mit der Bühne (Player + Chat,
`.mt-tv-fullscreen`).

**Shorts:** ↑/↓ blättern nur, solange das Video markiert ist; → springt in die
Aktionsleiste, ← zurück. Nur das aktive Short ist erreichbar. Am Fernseher
steht die Leiste NEBEN dem Video (`data-short-rail="outside"` statt
`"overlay"`, umgeschaltet in `app.css`): Ein Hochformat-Video lässt auf 16:9
ohnehin die halbe Fläche frei, da gehören die Knöpfe hin und nicht aufs Bild.
Auf Handy und Tablet bleibt es beim Overlay — dort ist daneben kein Platz.
`data-tv-right` bleibt gesetzt: Die Zuordnung soll nicht davon abhängen, wo die
Leiste gerade sitzt.

## Stellschrauben im Markup

| Attribut                                | Bedeutung                                                                                                                     |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `data-tv-skip`                          | Teilbaum ist für die Fernbedienung unsichtbar                                                                                 |
| `data-tv-trap`                          | begrenzt die Navigation auf sich (wie `aria-modal`); beim Öffnen wandert der Fokus hinein, beim Schließen zurück zum Auslöser |
| `data-tv-autofocus`                     | Ziel beim Betreten der Seite; an einem Container: dessen erstes Element                                                       |
| `data-tv-up/down/left/right`            | feste Nachbarn (CSS-Selektor, `stop` = Wand, `auto` = hier doch die Geometrie), gilt auch für Nachfahren                      |
| `data-tv-hide`                          | auf dem Fernseher ausblenden (Upload, Lautstärkeregler …)                                                                     |
| `data-scroll-row` / `data-scroll-arrow` | Scroll-Reihen bekommen Platz für den Ring, Blätter-Pfeile entfallen                                                           |
| `.mt-card` / `.mt-card-media`           | Karten: Ring und Anheben am Vorschaubild                                                                                      |
| `data-rich-text` / `.mt-rich-inline`    | Fließtext mit anwählbaren Wörtern (setzt der Markdown-Renderer selbst)                                                        |

**Regel für eigene Tasten-Handler:** Wer Pfeile/OK selbst verarbeitet (Player,
Shorts, Auswahllisten, Suchvorschläge), hängt am ELEMENT oder am `document` und
ruft `preventDefault()`. Die Navigation sitzt am `window` und läuft damit als
letzte — ein Handler am `window` liefe je nach Registrierungsreihenfolge davor
oder danach (dann bewegten sich Fokus UND Inhalt).

## Stolperfallen der TV-WebView

Alle im Android-TV-Emulator (API 36, WebView 143) nachgestellt:

- **Textfelder:** Landet der Fokus auf einem Textfeld, klappt die WebView sofort
  die Bildschirmtastatur auf — die fängt ab dann das Steuerkreuz ab. Felder sind
  deshalb beim Betreten `readonly` (`data-tv-readonly`); erst OK gibt sie frei
  und holt die Tastatur (`@capacitor/keyboard` `show()`). Nur so kommt OK
  überhaupt an: Auf einem editierbaren Feld schluckt die WebView `DPAD_CENTER`
  (kein keydown), auf einem schreibgeschützten kommt es als `Enter`.
  `inputmode="none"` hält die Tastatur zwar zu, verschluckt OK aber ebenfalls.
- **Gehaltene Tasten:** Die WebView wiederholt das keydown, setzt aber KEIN
  `repeat`. Wiederholungen von OK werden deshalb am Takt erkannt (< 700 ms) und
  in der Capture-Phase geschluckt — sonst schaltete ein gehaltenes OK den Player
  im Takt an und aus. Die erste Wiederholung IST der lange Druck.
- **Fokus nach Seitenwechseln:** SvelteKit fokussiert nach jeder Navigation kurz
  den `<body>` (mit tabindex, das es gleich wieder entfernt), die WebView nimmt
  ihm den Fokus. Die Fokus-Rettung ignoriert `<body>`, sonst landete man auf der
  Karte nächst der Seitenmitte.
- **Ausrichtung:** Fernseher melden 960×540 dp, also 540 dp kleinste Breite —
  ohne Ausnahme gälten sie als Handy und bekämen Hochformat erzwungen (die App
  erschiene als schmaler Streifen).
- **HOME:** Die Hintergrundwiedergabe des Handys (WebView bleibt „sichtbar")
  ist auf Fernsehern aus, dazu kein automatisches PiP. Der Player pausiert beim
  Verstecken selbst — sonst hielt Chromium nur intern an und die
  „Läuft gerade"-Kachel des Fernsehers zeigte weiter „spielt".
- **Teilen:** Ein System-Share-Sheet haben die meisten TV-Geräte nicht; der
  Teilen-Dialog zeigt dort einen QR-Code.
- **Abgeschnittener Text:** Eine eingeklappte Beschreibung (`line-clamp` +
  `overflow: hidden`) ist für die Fernbedienung gesperrt (`data-tv-skip`).
  Bekommt nämlich ein Zeitstempel oder Link im verborgenen Teil den Fokus,
  scrollt der Browser den abgeschnittenen Kasten IN SICH — auf dem Schirm sah
  das aus, als läge Text über Text. Einstieg ist „Mehr anzeigen"; ausgeklappt
  sind die Marken normal anwählbar.
- **Ring im Fließtext:** Zeitstempel, #hashtags und Links sind einzelne
  Fokus-Ziele mitten in der Zeile. Der normale Ring (3 px + 2 px Abstand) ist
  höher als eine Textzeile; am Fernseher bekommt der Absatz deshalb mehr
  Zeilenabstand (`[data-rich-text]`), die Marke eine eigene Zeilenhöhe und einen
  schmaleren Ring mit Fläche (`.mt-rich-inline`). Die Marke am Absatz ist ein
  data-Attribut, KEINE Klasse: Svelte schreibt `class` bei jeder
  Zustandsänderung neu und fegte eine von außen gesetzte Klasse weg.
- **Knöpfe IM Video:** Pause, Ton und ⋮ liegen innerhalb des Video-Rechtecks —
  für die Geometrie sind sie damit weder links noch rechts davon und blieben
  unerreichbar. Der Shorts-Feed verweist deshalb per `data-tv-left` auf
  `[data-short-controls]`; innerhalb der Gruppe entscheidet wieder die Geometrie
  (`data-tv-*="auto"`). Und ⇑/⇓ blättern nur, solange das Video SELBST markiert
  ist — sonst käme man aus der Knopfreihe nie wieder heraus.
- **Suchfeld:** Der bloße Fokus öffnet die Vorschläge dort NICHT — wer die
  Topbar durchquert, wollte nicht suchen, und aus der offenen Liste kam das
  Steuerkreuz nicht mehr heraus (↑/↓ gehören dann der Liste). Erst das Tippen
  klappt sie auf, ein Fokuswechsel schließt sie wieder (einen Klick daneben gibt
  es am Fernseher nicht). Zurück schließt über `registerDismiss`, und der
  Escape-Zweig MUSS `preventDefault()` rufen: Chromium leert sonst das
  `type="search"`-Feld, und das `input`-Ereignis riss die Liste sofort wieder
  auf — sie stand dann auch auf allen folgenden Seiten noch da. In der offenen Liste
  gehören ↑/↓ ebenfalls der Fokus-Navigation (nicht der eigenen Markierung):
  Nur so lässt sich das ✕ einer gemerkten Suche überhaupt anwählen (→ von der
  Zeile). Nach dem Entfernen springt der Fokus zurück ins Feld, damit die Liste
  offen bleibt.

## Anmelden per Zahlencode

Ablauf wie RFC 8628 (Device Authorization):

1. Der Fernseher ruft `POST /api/v1/auth/device` (`{ deviceName }`) und zeigt
   den **achtstelligen Zahlencode** (`1234-5678`) samt QR-Code auf
   `${PUBLIC_BASE_URL}/tv?code=…`.
2. Am Handy (angemeldet): `/tv` → `GET /api/v1/auth/device/:code` zeigt das
   Gerät, `POST …/approve` bzw. `…/deny`. Nicht angemeldet → Login mit
   `?next=/tv?code=…` (auch über OIDC, `safeNextPath` in `routes/oidc.ts`).
   Ein Handy mit installierter App öffnet `/tv` direkt in der App (App Link).
3. Der Fernseher fragt alle 5 s `POST /api/v1/auth/device/token`
   (`{ deviceCode }`): 202 = wartet, 403 = abgelehnt, 410 = abgelaufen, 200 =
   `{ user, sessionToken }` + Cookie — genau einmal.

**Ziffern, keine Buchstaben:** Fernbedienungen haben einen Ziffernblock, und am
Handy klappt bei `inputmode="numeric"` die Zifferntastatur auf. Das Feld auf
`/tv` formatiert beim Tippen (`1234-5678`) und fragt nach der achten Ziffer von
selbst nach — abtippen und bestätigen, mehr nicht. 10⁸ Kombinationen, und die
Abfrage verlangt eine Anmeldung und ist auf 20/min gedrosselt.

**Wo man das findet:** Nutzermenü, Drawer und Einstellungen führen als
„Gerät verbinden" auf `/tv` — nur auf Geräten, die NICHT selbst Fernseher sind.
Umgekehrt bietet die Anmeldeseite „Mit Zahlencode anmelden": Auch ein Handy oder
ein Browser ohne Passwortspeicher darf sich so anmelden und wird am bereits
angemeldeten Gerät bestätigt.

**Reihenfolge auf der Anmeldeseite:** Am Fernseher steht der Zahlencode ZUERST,
darunter SSO, ganz unten Benutzername/Passwort — Tippen mit der Fernbedienung
ist der letzte Ausweg, nicht der erste Vorschlag. SSO öffnet dort den
System-Browser (`nativeTryOpenExternal`); fehlt einer — auf vielen TV-Geräten
gibt es keinen —, sagt das eine Meldung, statt dass der Knopf ins Leere greift.
Überall sonst bleibt es bei Formular → SSO → Zahlencode.

Nur der SHA-256 des Geräte-Geheimnisses liegt in `device_logins`; Codes leben
10 Minuten, der Wartungs-Tick räumt auf. Bestätigen können nur Sessions, keine
API-Token (Default-Deny).

## Vom Handy abspielen

Wie bei YouTube: Ein angemeldetes Handy tippt ein Video an, es läuft am
Fernseher, das Handy wird zur Fernbedienung. Der Fernseher meldet sich dafür
beim Start als Bildschirm an (WebSocket, nur solange die App im Vordergrund
ist). Handys desselben Kontos sehen ihn automatisch; andere Konten koppeln
sich über „Mit Smartphone verbinden" (`/tv/link`, Zahlencode + QR, auch ohne
Anmeldung am Fernseher) und geben den Code unter `/tv` ein — derselben Seite
wie beim Anmeldecode. Per Handy gestartete Videos gehen sofort ins Vollbild,
unabhängig von der Autoplay-Einstellung. Alles Weitere: [cast.md](cast.md).

## Testen

**Im Browser** (schnell, für Layout und Navigation): Chromium mit Viewport
960×540 und einem User-Agent, der `MeshTubeTV` enthält — oder in den
Einstellungen „Fernseher-Oberfläche: Immer". Tasten per Tastatur.

**Im Emulator** (für alles, was die TV-WebView anders macht):

```bash
sdkmanager "system-images;android-36;android-tv;x86_64"
avdmanager create avd -n meshtube_tv -k "system-images;android-36;android-tv;x86_64" -d tv_1080p
emulator -avd meshtube_tv -no-window -no-audio -gpu swiftshader_indirect   # oder mit Fenster
pnpm app:sync && cd apps/mobile/android && ./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Fernbedienung per adb: `adb shell input keyevent KEYCODE_DPAD_DOWN`
(`DPAD_UP/LEFT/RIGHT/CENTER`, `BACK`, `HOME`, `MEDIA_PLAY_PAUSE`,
`MEDIA_FAST_FORWARD`); langer Druck: `input keyevent --longpress
KEYCODE_DPAD_CENTER`. Tastatur offen? `adb shell dumpsys input_method | grep
mInputShown`. In die WebView schauen (Debug-Build):

```bash
adb forward tcp:9333 localabstract:$(adb shell cat /proc/net/unix | grep -o 'webview_devtools_remote_[0-9]*' | head -1)
# dann chrome://inspect bzw. Playwright connectOverCDP('http://127.0.0.1:9333')
```

Der Emulator erreicht einen Dev-Server auf dem Host über dessen LAN-IP
(`http://10.4.0.2:3000`, siehe Cleartext-Ausnahme in `network_security_config`).
