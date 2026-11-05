# Gemeinsam ansehen (Watch Party)

Angemeldete Nutzer schauen ein Video synchron: Pause, Spulen, Tempo und
Videowechsel gelten für alle, dazu gibt es einen kleinen Chat. Das geht mit
lokalen Videos (`/watch/:id`) und mit föderierten (`/remote/:id`, z. B. von
PeerTube) — auch gemischt, die Party wechselt zwischen beiden. Nur normale
Videos: Shorts laufen im Swipe-Feed mit eigenem Player.

## Bedienung

- **Starten:** Watch- oder Remote-Seite → „Gemeinsam ansehen" (Aktionszeile,
  nur angemeldet). Die Party beginnt dort, wo der Gastgeber gerade ist — ein
  laufendes Video läuft einfach weiter. Das Panel leuchtet kurz auf; ein Tipp
  auf den aktiven Knopf („Watch Party") holt es jederzeit wieder in den Blick.
- **Einladen:** Im Panel steht der Einladungslink (`/party/<code>`), dazu
  „Link kopieren" und „Einladen" (Teilen-Dialog).
- **Beitreten:** Die Einladungsseite zeigt Gastgeber, aktuelles Video und wer
  gerade dabei ist. Gäste melden sich an und landen danach wieder dort.
  „Beitreten" führt direkt auf die Seite des Videos — synchron.
- **Panel** (Watch-Seite breit oben in der rechten Spalte, sonst unter der
  Aktionszeile): Mitglieder, Zustand, Einladungslink, „Alle dürfen steuern"
  (Gastgeber), Chat, „Verlassen" und „Für alle beenden" (Gastgeber).
- **Woanders unterwegs:** Leiste „Watch Party läuft · Zurück zur Party" am
  unteren Rand. Das Party-Video wandert dabei NICHT in den Miniplayer — dort
  liefe es ungesteuert weiter, während die anderen pausieren oder spulen.

## Wer steuert?

| Modus             | Wer darf Play/Pause/Spulen/Tempo/Video wechseln                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------- |
| `host` (Standard) | Nur der Gastgeber — **solange er verbunden ist**. Ist er weg, dürfen alle, sonst bliebe die Party eingefroren. |
| `all`             | Alle Mitglieder                                                                                                |

Zuschauer ohne Steuerrecht dürfen trotzdem **pausieren**: Das bleibt lokal
(„Du hast pausiert — die anderen schauen weiter"), bis sie auf Play oder
„Wieder synchron" tippen. Spulen oder ein anderes Tempo nimmt die Party zurück.

Ein **Videowechsel** entsteht, wenn jemand mit Steuerrecht per Link ein anderes
normales Video öffnet (auch Autoplay „nächstes Video"). Browser-Zurück/Vor
wechselt nicht — das ist Stöbern. Autoplay läuft nur beim Gastgeber weiter;
jeder andere hätte ein anderes „Nächstes" (eigene Warteschlange, eigene
Empfehlungen), die übrigen folgen ihm.

Verlässt der Gastgeber die Party, geht die Rolle an das Mitglied, das am
längsten dabei ist (nur verbundene). Ist niemand mehr da, endet die Party.

## Synchronisierung

Den Wiedergabestand hält **allein der Server** (`watch_parties`): Video (Art
`video`/`remote` + ID), läuft ja/nein, Position zum Zeitpunkt `positionAt`,
Tempo und eine Laufnummer `seq`. Geschrieben wird nur bei Befehlen, nie im
Sekundentakt. Weil die ID lokal oder föderiert sein kann, hat sie keinen
Fremdschlüssel — wird ein Video gelöscht, zeigt die Seite den Mitgliedern
„nicht gefunden", bis jemand wechselt.

Jeder Client:

- gleicht seine Uhr mit dem Server ab (`ping`/`pong`, die Messung mit der
  kürzesten Laufzeit zählt),
- rechnet die Soll-Position hoch (`position + (jetzt − positionAt) × tempo`),
- zieht den Player jede Sekunde nach: Abweichung > 1,2 s beim Abspielen bzw.
  > 0,3 s pausiert → spulen; danach 3 s Ruhe zum Puffern,
- übernimmt eigene Befehle sofort selbst (sonst zöge ihn der Takt bis zur
  Antwort auf den alten Stand zurück).

Ob ein Player-Ereignis vom Nutzer kommt oder vom eigenen Nachziehen, entscheidet
der Vergleich mit dem Party-Stand: Ein „play", während die Party ohnehin
spielt, ist ein Echo. `seeked` kurz nach eigenem Spulen ebenso.

Blockiert der Browser das Abspielen (Autoplay ohne Geste, etwa nach dem
Neuladen), zeigt das Panel „Mitschauen".

Die Sitzung liegt im **sessionStorage**: Neuladen setzt sie fort (und zieht mit,
falls die Party inzwischen weiter ist), ein zweiter Tab tritt nicht automatisch
bei — sonst wechselte das Stöbern dort das Video für alle.

## Rechte und Sicherheit

- Alles nur angemeldet (Session); API-Token sind per Default-Deny ausgeschlossen.
- Verbinden darf nur, wer beigetreten ist (`watch_party_members`). Der
  **Einladungscode** (12 Zeichen, 72 Bit Zufall) ist das Geheimnis zum
  Beitreten — die Party-ID (UUIDv7) ist es nicht.
- Jedes Mitglied sieht das Video mit **seinen** Rechten. Die Party gibt nichts
  frei: Ein privates Video des Gastgebers bleibt für die anderen gesperrt (das
  Panel warnt den Gastgeber). Die Einladungsseite zeigt das Video nur, wenn der
  Betrachter es sehen darf.
- Videowechsel prüft die Rechte dessen, der wechselt; Shorts werden abgelehnt.
  Föderierte Videos wie beim Cast: hier bekannt und mit abspielbarem Stream.
- Drosseln je Verbindung: 30 Befehle bzw. 8 Chat-Nachrichten je 10 s,
  Chat höchstens 300 Zeichen (Klartext, Emojis über Twemoji).
- Beendete Parties und solche ohne Leben seit 2 h gelten als beendet; der
  Wartungs-Job löscht sie nach einem Tag.

## Technik

| Stelle                                                                            | Was                                                                                                                                                                                  |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/server/src/services/watchParties.ts`                                        | Regeln, DB (Anlegen, Beitritt, Befehle, Gastgeberwechsel, Aufräumen)                                                                                                                 |
| `apps/server/src/plugins/watchParty.ts`                                           | Hub: Sockets je Party, Valkey Pub/Sub `party:<id>`, Anwesenheit (ZSET `party:presence:<id>`, Mitglied `<user>:<instanz>`), Chat-Verlauf (Liste `party:chat:<id>`, 50 Einträge, 24 h) |
| `apps/server/src/routes/watchParties.ts`                                          | REST + WebSocket `/api/v1/parties/:id/ws`                                                                                                                                            |
| `apps/web/src/lib/party/party.svelte.ts`                                          | Client: Verbindung, Uhrabgleich, Nachziehen, Echo-Erkennung                                                                                                                          |
| `Player.svelte` (`partyVideoId`)                                                  | überlässt Start/Position/Pause der Party, meldet Nutzeraktionen                                                                                                                      |
| `PartyButton.svelte`, `PartyPanel.svelte`, `PartyMiniBar.svelte`, `/party/[code]` | Oberfläche (Knopf auf Watch- und Remote-Seite)                                                                                                                                       |

**Fallstrick `untrack`:** Wer die Party aus einem `$effect` heraus anstößt
(`registerPartyPlayer` im Player, `initParty` im Layout), darf dabei keinen
Party-Zustand mitlesen — sonst hängt der Effekt daran. Beide Stellen laufen
deshalb über `untrack`. Ohne das meldete jedes lokale Pausieren den Player neu
an (und hob die Pause auf), und eine gemerkte Party startete nach dem Neuladen
in einer Endlosschleife neu.

**Fallstrick später Rücksprung:** Wechselt der Gastgeber per Link auf ein
Video, bindet sich dessen Player ein, BEVOR die Party ihn übernimmt (das
passiert erst in `afterNavigate`). Sein Sprung an die gemerkte Stelle wartet
aber auf die Metadaten des Streams und kam deshalb NACH dem Angleichen — beim
Gastgeber als echtes Spulen gewertet und an alle verteilt. Der Sprung prüft
deshalb beim Ausführen, ob inzwischen die Party übernommen hat.

## Android-App

Die native App spricht dasselbe Protokoll (`party/PartyManager.kt`, app-weit wie
der Player; Oberfläche `ui/party/`). Anmeldung am WebSocket über den Bearer der
Sitzung (wie der Livechat), Einladungslinks `/party/<code>` öffnen die eigene
Einladungsseite (App Link + `DeepLinks`).

- **Knopf und Panel** wie im Web: „Gemeinsam ansehen“ in der Aktionszeile (läuft
  die Party auf dem Video, wird er zu „Einladen“), das Panel steht unter den
  Video-Infos.
- **Am Fernseher** genauso, nur ohne Teilen-Menü und Zwischenablage: „Einladen“
  zeigt einen QR-Code des Einladungslinks (die anderen scannen ihn mit dem Handy)
  samt Link — nach dem Start einer Party einmal von selbst. Der Party-Chat ist
  erst nach OK schreibbar (`rememberTvTextEntry`), sonst klappte die Tastatur
  schon beim Durchblättern des Panels auf. Ohne Miniplayer endet die Wiedergabe
  dort mit dem Verlassen der Watch-Seite; die Leiste „Zurück zur Party“ steht
  auch am Fernseher und ist per Fernbedienung erreichbar. Beitreten geht am
  Fernseher nicht — Einladungen sind Links.
- **Abgeglichen wird, solange der Player das Party-Video spielt** — auf der
  Watch-Seite, im Miniplayer und im Hintergrund (anders als im Web gibt es dort
  einen Miniplayer). `PartyAttachEffect` zählt nur noch, ob eine Watch-Seite des
  Party-Videos zu sehen ist (sonst die Leiste „Watch Party läuft · Zurück zur
  Party“ über dem Miniplayer). Der Sekundentakt läuft nur, solange die Party den
  Player steuert.
- **Hintergrund-Pause der App ist kein Befehl:** Bei abgeschalteter
  Hintergrundwiedergabe (bzw. HOME am Fernseher, weggewischtes Bild-im-Bild) hält
  der `PlayerManager` selbst an und meldet das über `backgroundPaused`. Solange
  ruht der Abgleich — sonst ginge die Pause als „Pause“ an alle (wer steuern
  darf) bzw. der Takt würfe das Video im Hintergrund wieder an. Zurück in der
  App springt es an die Stelle der anderen.
- **Videowechsel als Zustand, nicht als Ereignis:** Verlässt die Party ein Video,
  merkt sich der Manager das (`pendingMove`, mit laufender Nummer). Eine
  Watch-Seite, die schon VORHER offen war, zieht zum aktuellen Party-Video um —
  sofort, oder erst wenn sie wieder zu sehen ist (Hintergrund, weiter hinten im
  Verlauf). Seiten, die danach geöffnet werden, bleiben, wo sie sind (ein
  bewusst wieder geöffnetes früheres Party-Video). Früher war das ein
  `SharedFlow` ohne Puffer: Ohne zuhörende Seite (Miniplayer, Fortsetzen nach
  dem Start) ging der Wechsel verloren.
- **Ohne Watch-Seite lädt die Party selbst:** Spielt der Player ein verlassenes
  Party-Video und ist keine Seite des Party-Videos eingebunden, holt der
  Manager das neue Video (lokal bzw. föderiert, mit Untertiteln) und legt es an
  der Party-Stelle in den Player (`followInPlayer`, gemeinsamer Baustein
  `videoPlaybackItem` wie die Watch-Seite). Der Miniplayer wechselt so mit.
- **Eigene Aktionen** erkennt der Manager am Vergleich mit dem Party-Stand (wie
  das Web), seine eigenen Eingriffe am Player sind zusätzlich ausgeblendet.
  Pausen, die nicht vom Nutzer kommen (Audio-Fokus, Kopfhörer raus), bleiben
  lokal („Du hast pausiert“). Der 2×-Schub (lange drücken) ist in der Party aus.
- **Fallstrick neues Element:** `PlayerManager.play()` setzt das neue Element
  SOFORT und stellt danach Tempo und Play-Zustand um. Ein Flag aus einem
  `current`-Sammler käme dafür zu spät — beim Nachziehen eines Videowechsels
  ging so ein „Pause“ an alle. Befehle zählen deshalb erst, wenn das Element
  des Players dasselbe Objekt ist wie beim letzten Abgleich (`syncedItem`).
- **Nach dem Puffern** (Start, Sprung, Netz) gleicht die App noch einmal genau ab
  (> 0,4 s), außer in der Schonfrist nach einem eigenen Sprung: Während des
  Ladens stand die Position, die Party lief weiter — knapp unter 1,2 s blieb man
  sonst dauerhaft hinterher.
- Wer die Watch-Seite des Party-Videos öffnet, startet NICHT selbst
  (`playWhenReady = false` ab Party-Position) — ein Start ginge als „Play“ an
  alle; ob es läuft, entscheidet der Abgleich.
- **Übersteht das Beenden der App** (wie im Web das Neuladen): ID, Code, Konto,
  Instanz und Video liegen in den SharedPreferences `watch_party`. Beim Start
  fragt die App `GET /parties/:id` (nur mit demselben Konto auf derselben
  Instanz; ohne Netz ein paar Versuche, dann beim nächsten Start) — beendet,
  verlassen oder abgelaufen ⇒ vergessen. Ist die Party inzwischen bei einem
  anderen Video, zieht eine wiederhergestellte Watch-Seite des alten nach (der
  Wechsel zählt für jede Seite, auch eine, die erst nach der Antwort entsteht);
  sonst steht die Leiste „Zurück zur Party“ über dem Miniplayer.
  Verlassen, Beenden, Abmelden und Kontowechsel vergessen sie.
