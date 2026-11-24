# Livechat (Phase 11, Twitch-Style)

Jeder Livestream hat einen Echtzeit-Chat neben dem Player (auf Mobil unter dem
Player). Voraussetzung ist ein Livestream (Phase 10) — der Chat hängt an dessen
`streamId`, die Moderation am Kanal.

## Transport

- **WebSocket** `/api/v1/chat/:streamId` (`@fastify/websocket`). Auth über das
  Session-Cookie (Web), `Authorization: Bearer <sessionToken>` (native App) oder
  `?token=<sessionToken>` für Clients, die am Handshake keinen Header setzen
  können. Anonyme können mitlesen, senden nur
  im [Gäste-Chat](#gäste-chat), wenn der Streamer ihn eingeschaltet hat.
- **Fan-out über Valkey Pub/Sub** (`chat:<streamId>`): Jede Server-Instanz hält
  ihre lokalen Sockets, publiziert Ereignisse an Valkey und verteilt eingehende
  an ihre Sockets — so bleiben mehrere Instanzen möglich. Fällt Valkey aus,
  funktioniert der lokale Fan-out weiter.
- **Persistenz:** `chat_messages` (mit `deletedAt`/`deletedBy`). Beim Join werden
  die letzten 50 nicht-getilgten Nachrichten geladen — der Chat übersteht damit
  einen Server-Neustart. Der Dev-Proxy (Vite) reicht die WebSocket mit `ws: true`
  weiter; in Produktion muss der Reverse-Proxy `/api/v1/chat` als WS-Upgrade an den
  API-Server routen.

## Rollen & Badges

Serverseitig je Nachricht bestimmt (kein Vertrauen auf den Client):

| Rolle       | wer                              | Badge           |
| ----------- | -------------------------------- | --------------- |
| `streamer`  | Kanal-Inhaber                    | Krone (amber)   |
| `admin`     | Instanz-Admin                    | Schild (accent) |
| `moderator` | Eintrag in `channel_moderators`  | Schwert (grün)  |
| `user`      | alle übrigen angemeldeten Nutzer | —               |
| `guest`     | ohne Konto (Gäste-Chat)          | „Gast“ (Text)   |

Nutzerfarben sind deterministisch aus der User-ID.

## Moderation

Aktionen laufen über WebSocket **und** REST (`/api/v1/chat/:streamId/mod/*`):

- **Nachricht löschen** → Broadcast `message_deleted` (verschwindet live überall).
- **Timeout** (1 min / 10 min / 1 h / 24 h) und **Ban** (permanent), kanalweit
  (`chat_restrictions`, genau eine aktive Sperre pro Nutzer). Beim Setzen werden
  die bisherigen Nachrichten des Nutzers getilgt (`purge`).
- **Unban / Chat leeren / Slow-Mode** (0–120 s).
- **Schutzregeln:** Streamer/Admins sind unantastbar; Mods dürfen nur normale
  Nutzer und Gäste moderieren (nicht andere Mods). Gesperrte können nicht senden
  (Fehler mit Restdauer), Anonyme nur lesen (außer im Gäste-Chat). Alles serverseitig erzwungen — normale Nutzer
  sehen keine Mod-Menüs und die API lehnt Mod-Aktionen mit 403 ab.

## Schutz gegen Spam

- **Rate-Limit + Slow-Mode + Dublettenschutz PRO NUTZER** (nicht pro Verbindung —
  mehrere Tabs teilen dasselbe Limit): Token-Bucket (Burst 3, danach ~1/s),
  identische Folgenachricht wird abgelehnt. In-memory pro Server-Instanz.
- **Max. 500 Zeichen**, **Slow-Mode** pro Kanal 0–120 s (Mods/Streamer/Admin
  ausgenommen).
- Mod-Berechtigungen werden bei JEDER Aktion frisch aus der DB geprüft — ein
  entzogener Moderator verliert seine Rechte sofort (auch auf offener Verbindung).

## Frontend

- **Chat-Panel** (`LiveChat.svelte`) rechts neben dem Live-Player (mobil darunter):
  Auto-Scroll mit „neue Nachrichten"-Pille beim Hochscrollen, Badges + Farben,
  Emoji-Picker, Verbindungs-Indikator, automatischer Reconnect (2 s, dann
  wachsend bis 30 s, gestreut — nach einem Server-Neustart kämen sonst alle
  Zuschauer im selben Takt zurück; zurückgesetzt beim `welcome`). Hover über
  eine Nachricht zeigt das genaue Datum samt Sekunden.
- **Die Verbindung hängt NUR am Wert der Stream-ID** (`$derived(streamId)` im
  Panel). Props sind Getter: Reicht ein Elternteil `stream.id` durch und ersetzt
  `stream` regelmäßig — das Live-Dashboard bei jedem Stats-Poll alle 3 s —, lief
  der Verbindungs-Effekt bei jedem Poll neu (Socket zu, Verlauf neu, Sprung ans
  Ende: der Chat flackerte). E2E `chat-verbindung.mjs` zählt die Verbindungen.
  Jeder Socket-Handler prüft, ob seine Verbindung noch die aktuelle ist; ein
  abgelöster Socket feuert beim Schließen noch `error`/`close`.
- **Verlauf und Live-Nachrichten**: Der Server meldet den Zuschauer im Hub an,
  BEVOR er den Verlauf lädt. Was in diesem Fenster live ankommt, hängt das Panel
  hinter den Verlauf (sonst ersetzte der Verlauf es); die Flüster-Historie wird
  gegen schon live eingetroffene Flüsternachrichten abgeglichen.
- **Chat im Vollbild** (wie YouTube): Ins Vollbild geht nicht der Player, sondern
  die ganze Bühne (`stageEl` in `/live/[handle]`) — Player links, Chat rechts.
  Der Player nimmt das Ziel als Prop `fullscreenTarget` entgegen und blendet
  dann einen Chat-Schalter in seine Steuerleiste ein (`chatAvailable` +
  `onToggleChat`). Jeder Vollbild-Einstieg beginnt OHNE Chat — wer ihn will,
  klickt den Schalter (bewusst keine gemerkte Präferenz).
  Ausgeblendet heißt `display:none` — der Chat darf NIE ausgehängt werden, sonst
  reißt der WebSocket und die History wird neu geladen. Beim Wiedereinblenden
  scrollt das Panel ans Ende (Prop `visible`), weil ein unsichtbarer Container
  keine Scroll-Höhe hat.
- **Kontextmenü pro Nachricht** (`pressMenu` + `CommentActionMenu`, wie bei den
  Kommentaren): Rechtsklick öffnet ein Popover am Cursor, Langdruck ein
  Bottom-Sheet; der 3-Punkte-Button beim Hovern ist der Maus-Weg zum selben
  Menü. Einträge: Antworten, Text kopieren — für Owner/Mods/Admins zusätzlich
  Löschen, An-/Ablösen, Timeout (füllt dieselbe Menü-Instanz mit den Presets,
  wirkt wie ein Untermenü) und Bannen. Die angepinnte Nachricht hat ihr eigenes
  Menü (Kopieren, Lösen). Der Nachrichtentext ist `select-none`, sonst markiert
  der Langdruck Text und iOS zeigt sein eigenes Menü.
  Das Menü wird bewusst INNERHALB des Chat-Panels gerendert und nicht über den
  globalen `actionMenuState` im Layout: im Vollbild hängt der Chat im
  Fullscreen-Element, und was außerhalb davon liegt, zeichnet der Browser nicht.
- **Mod-Leiste** im Kopf (nur für Owner/Mods/Admins): Slow-Mode, Chat leeren.
- **Mod-Verwaltung** im Studio (`/studio/live/<channelId>`, `ChatModerators.svelte`):
  Moderatoren per Handle hinzufügen/entfernen, aktive Sperren einsehen/aufheben.

## Systemnachrichten

Moderationsereignisse erzeugen zentrierte System-Hinweise im Chat, z. B.
„_X wurde dauerhaft gebannt — von Y._".

## Extras

- **Rich-Text** (`chatText`-Action): Emojis (Twemoji), klickbare http(s)-Links und
  hervorgehobene `@Mentions` — XSS-sicher (nur textContent/createElement, keine
  `javascript:`-Links).
- **Antworten:** Klick auf einen Namen setzt `@Name ` in die Eingabe.
- **`/me`-Aktionen** (Twitch-Stil): „/me tanzt" → kursiv in der Nutzerfarbe.
- **Zeitstempel** beim Hovern über eine Nachricht (Tooltip).
- **Tages-Trenner:** Wechselt im Verlauf der Tag (über Mitternacht, oder der
  Verlauf reicht aus dem letzten Stream herüber), steht dazwischen eine Pille mit
  dem Wochentag bzw. — älter als sechs Tage — dem Datum. Vor der ersten Nachricht
  nur, wenn sie nicht von heute ist. Web und App.
- **Weiches Nachrücken:** Neue Nachrichten schieben die Liste weich nach (wie
  Twitch/Kick), in Web und App. Ob jemand hochgescrollt hat, entscheidet nur eine
  echte Eingabe (Rad, Finger, Scrollbalken) — während des Gleitens liegt die Liste
  kurz nicht am Ende. Bei „Bewegung reduzieren" oder großem Rückstand springt sie.
- **Angepinnte Nachricht:** Owner/Mods pinnen eine Nachricht („Anpinnen" im
  Mod-Menü); sie erscheint oben im Chat (auch für neu Beitretende) bis sie gelöst
  wird. In-memory pro Stream.

## Emotes

- **Unicode-Emojis** (Twemoji-Grafiken, wie in den Kommentaren).
- **Instanz-Emotes:** Der Admin lädt unter **Admin → Emotes** Bilder mit einem Code
  hoch (`emotes`-Tabelle, sharp → WebP 128 px). Im Chat als `:code:` nutzbar
  (`chatText`-Action + `#lib/emotes.ts`-Registry), inkl. Emote-Picker neben dem
  Emoji-Picker. Öffentliche Liste: `GET /api/v1/emotes`.

## Memberliste, Flüstern und Reaktionen

### Präsenz

Der Hub (`plugins/chat.ts`) führt zwei Valkey-Sorted-Sets je Stream:
`chat:presence:<id>` (angemeldete Nutzer → letzter Beat) und
`chat:viewers:<id>` (jede Verbindung → letzter Beat, auch anonyme). EIN Timer
pro Instanz frischt alle lokalen Verbindungen im 30-s-Takt auf; abgelaufene
Einträge (> 95 s) räumt die Abfrage selbst weg — ein hart abgestürzter Client
hinterlässt kein `leave()`, nur einen alten Score. Ohne Valkey fällt die
Präsenz auf die lokale Sicht der Instanz zurück — SOFORT, wenn die Verbindung
nicht steht (`redis.status`): ioredis hielte die Befehle sonst bis zum nächsten
Verbindungsversuch fest (bis ~10 s je Abfrage). `pipeline.exec()` lehnt bei
Verbindungsfehlern nicht ab, sondern liefert die Fehler je Befehl — auch das
zählt als „nicht erreichbar".

Der WebSocket-Handler hängt seine Listener SOFORT an, vor dem ersten `await`
(wie Cast und Watch Party): Ein `close` während der Vorbereitung (Stream, Rolle,
Verlauf laden) kam sonst nie an — der Socket blieb für immer im Hub, und der
Heartbeat hielt ihn als Geist in Memberliste und Zuschauerzahl. Nachrichten aus
diesem Fenster warten, bis der Handler steht.

Die Liste kommt **auf Anfrage** (`{type:'members'}`), nicht als Push: bei
tausenden Zuschauern wäre ein Broadcast pro Beitritt/Abgang der teuerste Teil
des Chats. Beim Beitritt gibt es nur die Zahl fürs Abzeichen
(`{type:'member_count', total}`) — vorher lud jeder Beitritt die ganze Liste
(bis 200 Namen, Avatare, Rollen), bei einem Streamstart also tausendfach. Das Panel pollt alle 15 s, solange es offen ist. Ausgeliefert werden
höchstens `CHAT_MEMBER_LIST_LIMIT` (200) Einträge, gruppiert nach Rolle.

Rollen werden gebündelt aufgelöst (`describeChatMembers`) — bei 200 Anwesenden
wären es sonst 200 DB-Rundreisen für eine Liste, die im Sekundentakt aktualisiert.

### Flüstern

Private Nachrichten (`chat_whispers`), Klick auf das Sprechblasen-Symbol in der
Memberliste. Gehen **nie** über den Hub, sondern gezielt an die Verbindungen
beider Beteiligten (`hub.sendToUser`, instanzübergreifend über den Valkey-Kanal
`chatuser:<userId>`). Beim Verbinden werden die letzten 50 nachgeliefert, damit
ein Neuladen keine laufende Unterhaltung verschluckt.

Eine kanalweite Chat-Sperre (Timeout/Ban) gilt auch fürs Flüstern — sonst wäre
sie über die Memberliste trivial zu umgehen. Die Drosselung läuft in einem
eigenen Bucket (`whisper:<streamId>`): Flüstern darf das öffentliche Rate-Limit
weder verbrauchen noch umgehen.

### Reaktionen

`chat_message_reactions` (Primärschlüssel Nachricht+Nutzer ⇒ genau eine
Reaktion pro Nutzer; dasselbe Emoji nochmal nimmt sie zurück). Feste kleine
Auswahl (`chatReactionEmojis`) — frei wählbare Emojis ließen die Zähler-Zeile
unter jeder Nachricht endlos wachsen.

Der Server schickt nach jeder Änderung den **fertigen Zählstand** an alle
(`{type:'reactions'}`), statt die Clients hochrechnen zu lassen — sonst laufen
gleichzeitige Klicks auseinander. Die eigene Markierung schaltet der Client
optimistisch um, weil das Ereignis nur Zahlen trägt, nicht „wer".

Reaktionen überleben ins Chat-Replay des VODs.

## Anzeige-Einstellungen und Popup

Im Chat-Menü (⋮): **Zeitstempel** (Standard: aus) und **Reaktionen** (Standard: an) ein/aus (localStorage
`mt_chat_prefs`, pro Browser wie bei YouTube) sowie **Chat in neuem Fenster
öffnen**. Das Popup läuft unter `/live/@handle/chat`; das Layout schaltet für
diesen Pfad in den `chromeless`-Modus (kein Topbar/Sidebar/BottomNav). Die
Live-Seite zeigt dann einen Platzhalter mit „Chat wiederherstellen".

## Chat nach Streamende leeren

Studio → Live: „Chat nach Streamende leeren". Beim Übergang live → offline
setzt `clearMessagesForNewSession` `chat_messages.clearedAt` — **nicht**
`deletedAt`.

Der Unterschied ist der ganze Punkt: `deletedAt` ist eine Moderations-Löschung
und nimmt die Nachricht auch aus dem Chat-Replay. `clearedAt` räumt nur die
LIVE-Ansicht; das Replay des gerade aufgezeichneten VODs liest sie weiter — also
genau die Aufzeichnung, für die `recordVod` eingeschaltet wurde. Die Clients
bekommen dasselbe `{type:'cleared'}`-Ereignis wie bei der Mod-Aktion; Flüster-
Nachrichten bleiben davon unberührt (sie gehören keinem Chatverlauf an).

## Gäste-Chat

Studio → Live → **Gäste-Chat** (Schalter unter dem Chat, `live_streams.anonymousChat`):
Zuschauer ohne Konto schreiben mit selbst gewähltem Namen mit. Der Schalter
speichert sofort (eigener PATCH, nicht über „Speichern") — in einer Spam-Welle
zählt jede Sekunde. Offene Chats bekommen `{type:'settings', anonymousChat}`
und blenden das Namensfeld ein bzw. aus, ohne neu zu laden.

- **Identität:** Der Client schickt `{type:'guest', name, token?, ticket?}`. Ohne
  (gültigen) Token stellt der Server einen neuen aus (`mtg_…`, in `chat_guests`
  nur sein SHA-256) und schickt ihn EINMAL zurück; der Browser merkt ihn sich
  mit dem Namen in localStorage `mt_chat_guest` und setzt nach Neuladen oder
  Reconnect still fort. Ohne Token-Pflicht könnte jeder unter der ID aus einer
  fremden Nachricht schreiben. Autor-Kennung überall `guest:<id>`
  (`CHAT_GUEST_PREFIX`) — Löschen, Timeout, Bann, Purge und Entsperren laufen
  damit über dieselben Wege wie bei Konten.
- **Bei JEDER Gast-Nachricht frisch geprüft:** Schalter an, und der Gast darf
  den Stream überhaupt sehen (`guestMayChat`: offen ohne Anmeldung, im
  Passwort-Modus mit dem Gäste-Ticket der Freischaltung; „nur angemeldet",
  Kreis oder ein nicht öffentlicher Kanal schließen Gäste aus). Abschalten und
  ein neuer Zugriffsschutz wirken so sofort, nicht erst beim nächsten Verbinden.
- **Namen:** 2–30 Zeichen, keine Steuer-/Formatzeichen (`\p{C}` — Nullbreiten-
  und Bidi-Zeichen machten sonst aus einem Namen optisch einen anderen),
  Kanalname, Handle und Name des Inhabers sind tabu. Gast-Nachrichten tragen
  das Abzeichen „Gast" und speichern den Namen von damals selbst
  (`chat_messages.guestName`) — Umbenennen ändert alte Nachrichten nicht.
- **Sperren treffen auch das Netz:** Ein geleerter localStorage wäre sonst eine
  neue Identität. Die Sperre speichert zusätzlich die zuletzt genutzte
  Netzadresse des Gastes als HMAC (`lib/networkHash.ts`, IPv6 als /64 — innerhalb
  davon wechselt ein Gerät die Adresse von selbst). Sie gilt nur für GÄSTE aus
  diesem Netz, nie für angemeldete Nutzer. Hinter einem NAT oder Mobilfunk-CGNAT
  trifft ein Gast-Bann also auch andere Gäste — der Ausweg ist ein Konto.
- **Spam-Bremsen:** je Netz höchstens 5 neue Gast-Identitäten in 10 Minuten
  (die eigentliche Bremse — Slow-Mode und Rate-Limit gelten je Gast und
  begännen mit jeder neuen Identität bei null), dazu ein gemeinsames Budget
  aller Gäste eines Netzes (Burst 5, ~1/s) zusätzlich zum normalen Rate-Limit
  je Gast. In-memory pro Instanz wie die übrigen Drosseln.
- **Was Gäste nicht können:** reagieren, flüstern, angeflüstert werden; in der
  Memberliste stehen sie nicht.
- **Aufbewahrung:** Gäste ohne Besuch seit 30 Tagen verschwinden samt gehashter
  Netzadresse (Job `retention`), außer sie haben eine aktive Sperre. Ihre
  Nachrichten bleiben mit Namen im Verlauf und im Replay.
