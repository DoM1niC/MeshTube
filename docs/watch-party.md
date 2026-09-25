# Gemeinsam ansehen (Watch Party)

Angemeldete Nutzer schauen ein Video synchron: Pause, Spulen, Tempo und
Videowechsel gelten für alle, dazu gibt es einen kleinen Chat. Nur normale
Videos — Shorts laufen im Swipe-Feed mit eigenem Player.

## Bedienung

- **Starten:** Watch-Seite → „Gemeinsam ansehen" (Aktionszeile, nur
  angemeldet). Die Party beginnt dort, wo der Gastgeber gerade ist — ein
  laufendes Video läuft einfach weiter.
- **Einladen:** Im Panel steht der Einladungslink (`/party/<code>`), dazu
  „Link kopieren" und „Einladen" (Teilen-Dialog bzw. System-Teilen in der App).
- **Beitreten:** Die Einladungsseite zeigt Gastgeber, aktuelles Video und wer
  gerade dabei ist. Gäste melden sich an und landen danach wieder dort.
  „Beitreten" führt direkt auf die Watch-Seite — synchron.
- **Panel** (breit oben in der rechten Spalte, schmal unter der Aktionszeile):
  Mitglieder, Zustand, Einladungslink, „Alle dürfen steuern" (Gastgeber),
  Chat, „Verlassen" und „Für alle beenden" (Gastgeber).
- **Woanders unterwegs:** Leiste „Watch Party läuft · Zurück zur Party" am
  unteren Rand. Das Party-Video wandert dabei NICHT in den Miniplayer — dort
  liefe es ungesteuert weiter, während die anderen pausieren oder spulen.

## Wer steuert?

| Modus | Wer darf Play/Pause/Spulen/Tempo/Video wechseln |
|---|---|
| `host` (Standard) | Nur der Gastgeber — **solange er verbunden ist**. Ist er weg, dürfen alle, sonst bliebe die Party eingefroren. |
| `all` | Alle Mitglieder |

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

Den Wiedergabestand hält **allein der Server** (`watch_parties`): Video, läuft
ja/nein, Position zum Zeitpunkt `positionAt`, Tempo und eine Laufnummer `seq`.
Geschrieben wird nur bei Befehlen, nie im Sekundentakt.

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
- Drosseln je Verbindung: 30 Befehle bzw. 8 Chat-Nachrichten je 10 s,
  Chat höchstens 300 Zeichen (Klartext, Emojis über Twemoji).
- Beendete Parties und solche ohne Leben seit 2 h gelten als beendet; der
  Wartungs-Job löscht sie nach einem Tag.

## Technik

| Stelle | Was |
|---|---|
| `apps/server/src/services/watchParties.ts` | Regeln, DB (Anlegen, Beitritt, Befehle, Gastgeberwechsel, Aufräumen) |
| `apps/server/src/plugins/watchParty.ts` | Hub: Sockets je Party, Valkey Pub/Sub `party:<id>`, Anwesenheit (ZSET `party:presence:<id>`, Mitglied `<user>:<instanz>`), Chat-Verlauf (Liste `party:chat:<id>`, 50 Einträge, 24 h) |
| `apps/server/src/routes/watchParties.ts` | REST + WebSocket `/api/v1/parties/:id/ws` |
| `apps/web/src/lib/party/party.svelte.ts` | Client: Verbindung, Uhrabgleich, Nachziehen, Echo-Erkennung |
| `Player.svelte` (`partyVideoId`) | überlässt Start/Position/Pause der Party, meldet Nutzeraktionen |
| `PartyPanel.svelte`, `PartyMiniBar.svelte`, `/party/[code]` | Oberfläche |

**Fallstrick `untrack`:** Wer die Party aus einem `$effect` heraus anstößt
(`registerPartyPlayer` im Player, `initParty` im Layout), darf dabei keinen
Party-Zustand mitlesen — sonst hängt der Effekt daran. Beide Stellen laufen
deshalb über `untrack`. Ohne das meldete jedes lokale Pausieren den Player neu
an (und hob die Pause auf), und eine gemerkte Party startete nach dem Neuladen
in einer Endlosschleife neu.
