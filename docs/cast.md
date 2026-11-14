# Auf dem Fernseher abspielen

Wie bei YouTube: Das Handy (oder ein Browser) steuert einen Fernseher, auf dem
MeshTube läuft. Ein Video antippen startet es dort, das Handy wird zur
Fernbedienung (Pause, Spulen, Lautstärke, nächstes Video, Warteschlange).

Bildschirm ist jeder Browser mit **Fernseher-Oberfläche** (Einstellungen →
„Fernseher-Oberfläche: An", siehe [android-tv.md](android-tv.md)) — der
Browser eines Smart-TVs oder ein Rechner am Fernseher. Steuern kann jedes
angemeldete Gerät ohne Fernseher-Oberfläche. Die Endpunkte und WebSockets
unten sind nicht an die Web-Oberfläche gebunden — sie stehen auch nativen
Clients mit Bearer-Session offen.

## Welche Handys sehen welchen Fernseher?

| Beziehung                | Wie                                                                                       | Wie lange                                                                    |
| ------------------------ | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| **Konto** (`account`)    | Der Fernseher ist mit DEINEM Konto angemeldet. Kein Code nötig.                           | Solange er dort angemeldet ist und sich in den letzten 30 Tagen gemeldet hat |
| **Gekoppelt** (`linked`) | Am Fernseher „Mit Smartphone verbinden" → 8-stelliger Code, am Handy unter `/tv` eingeben | Bis eine Seite die Kopplung löst                                             |

Gekoppelt wird auch ein Fernseher ohne Anmeldung oder mit fremdem Konto — so
steuern Familie und Gäste denselben Fernseher.

## Bedienung

**Handy**

- Cast-Symbol in der Kopfleiste, in der Steuerleiste des Players und in der
  Aktionszeile unter dem Video. Es erscheint nur, wenn es überhaupt einen
  Fernseher gibt.
- Verbinden über die Kopfleiste nimmt das gerade offene Video mit — aber nur,
  wenn am Fernseher nichts läuft. Einen laufenden Film anderer ersetzt erst ein
  bewusster Tipp auf „Auf … abspielen".
- Solange die Verbindung steht, ersetzt die **Fernbedienung** den Player auf
  Watch-, Remote- und Live-Seite. Ein Video antippen (Link-Navigation) startet
  es direkt am Fernseher. Neuladen oder „Zurück" tut das nicht.
- Kartenmenü: „Auf … abspielen" und „Zur Warteschlange am Fernseher" (nur
  lokale, normale Videos — die Warteschlange ist die der Watch-Seite).
- Shorts-Feed: ⋮ → „Auf … abspielen". Solange der Short am Fernseher läuft,
  schweigt er am Handy.
- Aus einer Liste (Playlist, Tag, Suche — docs/listen-wiedergabe.md): Die
  Liste reist mit (`list` am `load`-Befehl, z. B. `list=<id>`). Der Fernseher
  öffnet das Video MIT ihr und spielt sie der Reihe nach weiter — geladen mit
  SEINER Anmeldung: Eine private Playlist, die das Fernseher-Konto nicht sehen
  darf, läuft dort wie ohne Liste. Er übernimmt nur die Listen-Parameter
  (`list`/`tag`/`search`), nie beliebige Query-Teile.
- Leiste „Läuft auf …" am unteren Rand auf allen anderen Seiten (nicht im
  Shorts-Feed und nicht unter der großen Fernbedienung).
- „Hier ansehen" beendet die Verbindung und spielt ab der Position des
  Fernsehers lokal weiter. Die Verbindung endet auch von selbst, wenn der
  Fernseher länger als 45 s weg ist.
- Einstellungen → „Fernseher": Liste mit Status; gekoppelte lassen sich
  entfernen.

**Fernseher**

- Nimmt Befehle an, solange die Seite sichtbar ist. Wird sie versteckt (HOME,
  anderer Tab), trennt er die Verbindung und gilt als „nicht erreichbar".
- Per Handy gestartete Videos spielen sofort im Vollbild, unabhängig von der
  Autoplay-Einstellung. Shorts starten mit Ton, obwohl der Feed sonst stumm
  beginnt.
- Toasts: „… ist jetzt verbunden", „… hat „…" zur Warteschlange hinzugefügt".
- `/tv/link` („Mit Smartphone verbinden" in Drawer, Nutzermenü, Einstellungen,
  auch ohne Anmeldung): Code + QR, gerade verbundene Handys, gekoppelte Konten
  (entfernbar), Name des Fernsehers.
- Eine vom Handy gefüllte Warteschlange läuft durch, auch wenn Autoplay aus ist.

## Rechte und Datenschutz

- **Starten** darf ein Handy nur, was es selbst sehen darf (Server prüft bei
  `load`/`enqueue`). Ob der Fernseher es sehen darf, entscheidet dessen eigene
  Sitzung beim Laden der Seite; sonst meldet er `NOT_AVAILABLE`, und das Handy
  zeigt „dort fehlt der Zugriff".
- **Titel und Bilder**, die ein Handy über den Fernseher erfährt, löst der
  Server mit den Rechten DIESES Handys auf (`renderCastState`). Ein
  gekoppelter Gast sieht ein privates Video des Fernseher-Kontos nur als
  „etwas anderes"; es fällt auch aus der angezeigten Warteschlange.
- **Warnhinweise** (sensible Inhalte) des Fernseher-Kontos gelten weiter: Der
  Player startet nicht hinter dem Warnschirm, Play vom Handy übergeht ihn
  nicht, das Handy zeigt „Am Fernseher bestätigen" (`CONFIRM_ON_TV`).
- **Kontowechsel am Fernseher** (An-/Abmelden) verbindet neu. Handys, die nur
  über das alte Konto durften, fliegen sofort raus.
- Kopplungscodes gelten 10 Minuten und nur einmal. Sie teilen sich die
  Eingabeseite `/tv` mit den Anmeldecodes; beide Code-Räume sind
  überschneidungsfrei (`codeTaken` bzw. der Gegencheck in `startDeviceLogin`).
- Das Geräte-Geheimnis liegt nur im localStorage des Fernsehers
  (`mt_cast_screen`), in der DB nur als SHA-256. Endpunkte für Fernseher
  weisen sich mit ID + Geheimnis im Body aus; API-Token sind für alle
  Cast-Endpunkte gesperrt (Default-Deny).

## Android-App

Die native App ist Fernbedienung (Handy-Seite) mit demselben Protokoll —
Bildschirm ist sie nicht (dafür bleibt der Web-TV-Modus).

- `cast/CastManager.kt` (app-weit wie Player und Party): Liste
  `GET /cast/screens`, WebSocket `/cast/remote/:id` mit dem Bearer der Sitzung,
  Befehle, optimistische Anzeige, Positions-Hochrechnung, 45 s Funkstille ⇒
  Ende, 4401/4403/4404 ⇒ „getrennt“. Die Verbindung wird mit Konto und Instanz
  gemerkt und beim Start nur fortgesetzt, wenn der Fernseher online ist.
  Verbinden hält ein lokal laufendes Video an. Im Hintergrund ruht die
  Verbindung: 30 s nach dem Verlassen der App schließt der Socket (kein Ping,
  der das Funkmodul wach hält — der Fernseher spielt weiter), die Sitzung
  bleibt, zurück in der App wird neu verbunden.
- Oberfläche `ui/cast/CastUi.kt`: Cast-Symbol in der oberen Player-Leiste und
  im Live-Kopf (nur wenn es einen steuerbaren Fernseher gibt), Auswahl als
  Bottom-Sheet über allen Seiten (`CastPickerHost`), Fernbedienung statt des
  Players auf Watch- und Live-Seite, Warteschlange unter dem Video, Leiste
  „Läuft auf …“ über dem Miniplayer, Fernseher-Liste unter „Gerät verbinden“.
- Ein Video öffnen schickt es zum Fernseher — nur beim ERSTEN Öffnen der Seite
  (`WatchViewModel.opened`); kehrt man per „Zurück“ zu einer Seite zurück, bleibt
  am Fernseher, was dort läuft (wie im Web).
- Die Lautstärketasten stellen die Lautstärke am Fernseher (5-%-Schritte),
  solange er verbunden und erreichbar ist — über `onKeyDown`/`onKeyUp`:
  `dispatchKeyEvent` ist an der `ComponentActivity` eingeschränkt (Lint).
- Läuft ein Short am Fernseher (⋮ → „Auf … abspielen“), steht er im Feed mit
  „Läuft auf …“ statt doppelt zu spielen (wie im Web).
- Ohne Netz keine Cast-Symbole (die gemerkte Liste wäre veraltet); kommt das Netz
  zurück, wird die Liste frisch geholt. Eine laufende Verbindung bleibt sichtbar.

## Aufbau

| Baustein                                 | Wo                                                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Tabellen                                 | `cast_screens`, `cast_links` (Migration 0074)                                                     |
| Kopplung, Rechte, Auflösung              | `apps/server/src/services/cast.ts`                                                                |
| Nachrichten-Hub (lokal + Valkey Pub/Sub) | `apps/server/src/plugins/cast.ts`                                                                 |
| Endpunkte + WebSockets                   | `apps/server/src/routes/cast.ts`                                                                  |
| Schemas/Typen                            | `packages/shared` → Abschnitt „Cast"                                                              |
| Fernseher-Seite                          | `apps/web/src/lib/cast/receiver.svelte.ts`                                                        |
| Handy-Seite                              | `apps/web/src/lib/cast/sender.svelte.ts`                                                          |
| Oberfläche                               | `CastButton`, `CastPicker`, `CastRemote`, `CastMiniBar`, `CastScreensSettings`, `/tv/link`, `/tv` |

### Endpunkte

| Methode    | Pfad                                                           | Wer                                                 |
| ---------- | -------------------------------------------------------------- | --------------------------------------------------- |
| POST       | `/api/v1/cast/screens`                                         | Fernseher registriert sich → `{ screenId, secret }` |
| POST       | `/api/v1/cast/screen/info` · `rename` · `link-code` · `unlink` | Fernseher (ID + Geheimnis im Body)                  |
| GET        | `/api/v1/cast/screens`                                         | Handy: steuerbare Fernseher                         |
| GET / POST | `/api/v1/cast/link-codes/:code` · `…/confirm`                  | Handy: Code prüfen / einlösen                       |
| DELETE     | `/api/v1/cast/screens/:id/link`                                | Handy: Kopplung lösen                               |
| WS         | `/api/v1/cast/screen`                                          | Fernseher (erste Nachricht `hello`)                 |
| WS         | `/api/v1/cast/remote/:screenId`                                | Handy (Cookie, Bearer bzw. `?token=`)               |

### Protokoll

Fernseher → Server: `{type:'hello', screenId, secret}`, danach
`{type:'state', state: CastReport}` (Änderungen gebündelt, dazu alle 5 s
während der Wiedergabe, solange ein Handy verbunden ist).

Server → Fernseher: `welcome`, `command` (mit aufgelöstem Element und
Absender), `controller` (joined/left), `linked`, `error`.

Handy → Server: `{type:'command', command: CastCommand}` — `load`, `enqueue`,
`dequeue`, `clearQueue`, `play`, `pause`, `seek`, `skip`, `volume`, `mute`,
`next`, `previous`, `stop`.

Server → Handy: `welcome` (mit letztem Zustand), `state`, `presence`, `error`.

Der Fernseher meldet nur Verweise (`{kind, id}`), nie Titel oder Bilder.
Position: Das Handy rechnet sie zwischen zwei Meldungen selbst hoch
(Empfangszeit per `performance.now()`), der Server rechnet für neu
hinzukommende Handys ebenso (`extrapolateReport`).

### Stolperfallen

- **Nachrichten vor dem ersten await:** Die WebSocket-Handler hängen ihre
  Listener SYNCHRON an und arbeiten Nachrichten in einer Promise-Kette ab. Der
  Fernseher schickt `hello` direkt nach dem Öffnen — ein `await` davor hätte es
  verschluckt.
- **Tote Verbindungen:** Ein Ping-Takt (30 s) für alle Sockets beendet
  Verbindungen ohne Pong. Sonst bliebe ein Fernseher, dem der Router die
  Leitung gekappt hat, bis zum TCP-Timeout „online". Die Pings halten nebenbei
  Reverse-Proxys mit Leerlauf-Timeout offen.
- **Mehrere Instanzen:** Online-Markierung `cast:online:<id>` (läuft ohne
  Auffrischung nach 75 s ab) und Freigabe per Compare-and-Delete — eine
  Instanz, deren Verbindung längst ersetzt ist, meldet sonst „offline".
- **Tests:** `injectWS` verbindet über einen In-Memory-Stream, der den
  Schließ-Handshake nicht zu Ende führt. Tests trennen mit `terminate()`,
  sonst sähe der Server `close()` erst nach 30 s.
- **Svelte:** Eine Variable namens `state` neben `$state(...)` macht aus der
  Rune einen Store-Zugriff (Komponenten nutzen deshalb `tvState`).
