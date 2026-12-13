# KI-Server (Untertitel, Übersetzung, Vorschläge)

MeshTube spricht einen **OpenAI-kompatiblen Server** an – entwickelt und gemessen gegen
[3DNS LLM](https://llm.3dns.eu) (Gufo: Qwen3-ASR für Sprache zu Text, Qwen4 als Sprachmodell).
Jeder andere Server mit `/v1/audio/transcriptions` und `/v1/chat/completions` geht genauso.

| Funktion                                       | Endpunkt                     | Wo                         |
| ---------------------------------------------- | ---------------------------- | -------------------------- |
| Untertitel erzeugen                            | `POST /audio/transcriptions` | Runner (Job-Typ `caption`) |
| Untertitel übersetzen                          | `POST /chat/completions`     | Server, im Hintergrund     |
| Titel, Beschreibung, Tags, Kapitel vorschlagen | `POST /chat/completions`     | Server, auf Knopfdruck     |

## Einrichten

Admin → Einstellungen → Medien → **KI-Server**:

- **Adresse** mit `/v1`, z. B. `https://llm.3dns.eu/v1` (ohne Pfad wird `/v1` ergänzt)
- **API-Schlüssel** (verschlüsselt gespeichert, verlässt den Server nur zum Runner)
- **Modell der Spracherkennung**, z. B. `qwen3-asr` – leer = Untertitel weiter über Whisper am Runner
- **Sprachmodell**, z. B. `qwen4-35b-a3b` – leer = keine Übersetzungen und Vorschläge
- „KI-Server verwenden“ anhaken, speichern, dann **Verbindung prüfen** (fragt `/models` ab und
  holt eine kurze Antwort; prüft den gespeicherten Stand).

Für automatische Untertitel nach jedem Upload zusätzlich „Auto-Untertitel: Sprache“ setzen
(gleicher Bereich, darüber). Am Runner ist nichts einzustellen: Er braucht nur `ffmpeg` und
bekommt Adresse, Schlüssel und Modell mit jedem Untertitel-Job (`asr` im Claim). Ein eigenes
`WHISPER_URL` des Runners gilt nur noch, solange die Instanz keine Spracherkennung vorgibt.

## Untertitel ohne Zeitstempel

Whisper-Server liefern WebVTT samt Zeiten (`response_format=vtt`). Qwen3-ASR und viele andere
liefern **nur Text** – `vtt`, `srt` und `timestamp_granularities` lehnt Gufo 0.42 ab,
`verbose_json` kommt mit leeren `segments`. Der Runner probiert `vtt` je Server einmal und
wechselt bei 400/413/415/422 dauerhaft in den **Abschnitts-Modus** (`apps/runner/src/segments.ts`):

1. Tonspur als 16-kHz-PCM, Lautstärke je 20 ms messen (blockweise, nie ganz im Speicher).
2. Sprechpausen finden – die Schwelle liegt zwischen Grundrauschen und Sprachpegel **dieser**
   Aufnahme. Eine feste Schwelle (`silencedetect`) fände bei Musik im Hintergrund keine Pause.
3. In Abschnitte von 2–10 s schneiden (Ziel 6 s): bevorzugt in Pausen ab 0,5 s (Satzgrenzen),
   sonst in kürzeren, notfalls an der leisesten Stelle. Reine Stille wird ausgelassen –
   Erkenner erfinden dort Text.
4. Abschnitte **nacheinander** erkennen; jeder bekommt das Ende des vorigen als `prompt`
   (Namen und Satzanfänge stimmen dann über die Schnittgrenze).
5. Cues an den Pausen **im** Abschnitt ausrichten (`cuesForChunk`): Der Text wird an den
   Wortgrenzen geteilt, die nach Sprechzeit zu den gemessenen Pausen passen – bevorzugt hinter
   einem Satzzeichen. Ein Untertitel steht so, solange er gesprochen wird, in der Pause steht
   nichts. Wort-Zeiten gibt es nicht; innerhalb eines Stücks ohne Pause bleibt es bei der
   anteiligen Verteilung, höchstens zwei Zeilen à 42 Zeichen je Cue.

Gemessen (Strix Halo, Qwen3-ASR): 111 s Video in 11,5 s, also rund zehnfache Echtzeit.
429/502/503 (auch die Wartungspause des Proxys mit `Retry-After`) wartet der Runner ab.

## Sprecherwechsel

Schalter „Untertitel nach Sprecherwechseln trennen“ (`aiSpeakerSplit`, braucht das Sprachmodell).
Der Erkenner liefert nur Text, keine Sprecher – `services/captionSpeakers.ts` lässt das
Sprachmodell deshalb **aus dem Text** eine Marke (`¶`) vor jeden erkennbaren Wechsel setzen
(Frage/Antwort, Gruß/Erwiderung, Einwurf). Das ist eine Schätzung, **keine Stimmerkennung**:
Bei Monologen passiert nichts, bei Durcheinanderreden liegt sie auch daneben. Echte
Sprechertrennung bräuchte ein Diarisierungs-Modell auf dem KI-Server.

- Der Wortlaut ist unantastbar: Eine Zeile zählt nur, wenn sie ohne Marken exakt der Vorlage
  entspricht; sonst bleibt sie unverändert.
- An einer Marke wird der Cue geteilt – jede Person bekommt ihren eigenen Untertitel (mindestens
  1 s, der Rest der Zeit anteilig nach Zeichen). Reicht die Zeit dafür nicht, bleibt es ein Cue
  mit je einer Zeile und Gedankenstrich.
- Nur automatisch erzeugte Spuren. Läuft im Hintergrund nach jedem Untertitel-Job, eine Spur
  nach der anderen (gemessen: 123 Cues in 14 s). Durchgesehene Spuren tragen den Block
  `NOTE meshtube:speakers` in der Datei; beim Start und beim Einschalten werden alle ohne ihn
  eingereiht (`queueMissingSpeakerSplits`) – die Schlange lebt nur im Arbeitsspeicher.

## Fehlende Untertitel nachrüsten

Auto-Untertitel gelten nicht nur für neue Uploads: Stellt der Admin Sprache, Geltungsbereich
oder den KI-Server um, bekommen vorhandene Videos ohne Spur in dieser Sprache sie nachträglich
(`services/captionBackfill.ts`) – je zehn, neueste zuerst, der nächste Schub erst, wenn kein
Untertitel-Job mehr offen ist (nach jedem beendeten Runner-Job, beim Start und stündlich).
Der Runner holt Untertitel-Jobs erst nach Transcodes und Importen, ein Upload wartet also nie
darauf. Ausgenommen bleibt, wofür es schon einmal einen Untertitel-Job gab: Ein Video ohne Ton
läuft nicht im Kreis, und eine vom Inhaber gelöschte Spur kommt nicht von selbst zurück
(im Studio lässt sie sich jederzeit neu erzeugen).

## Übersetzen

Studio → Video → Untertitel: Zielsprache ins Sprachfeld, an der Quellspur „Übersetzen → xx“.
`POST /api/v1/videos/:id/captions/translate {from, to}` antwortet sofort (202); der Fortschritt
steht in `GET …/captions/jobs` (`kind: 'translate'`), die fertige Spur ist „automatisch erzeugt“.

- Je Anfrage 30 Cues als nummerierte Zeilen (`12| Text`), die Antwort muss dieselben Nummern
  tragen. Ausgelassene Zeilen werden einmal nachgeholt, sonst bleibt dort das Original stehen –
  die Zeiten ändern sich nie.
- Laufende Übersetzungen leben **nur im Arbeitsspeicher** (Sekunden bis wenige Minuten). Nach
  einem Neustart startet man sie neu; Fehlschläge bleiben zehn Minuten in der Liste.

## Vorschläge

Studio → Video → „Vorschläge aus den Untertiteln“ (`POST /api/v1/videos/:id/ai/suggest`):
Das Modell bekommt das Transkript mit Zeitmarken alle ~30 s (bis 60 000 Zeichen, längere
gleichmäßig ausgedünnt) und antwortet mit JSON. Nichts davon wird ungeprüft übernommen
(`normalizeSuggestion`): Tags laufen durch dieselbe Normalisierung wie von Hand eingegebene,
Kapitel müssen bei 0:00 beginnen, streng aufsteigen und vor dem Ende liegen (nur ab 3 min,
nie bei Shorts). Gespeichert wird nichts – „Übernehmen“ füllt nur die Formularfelder.

## Fallen

- **Kein `response_format: json_object`**: Gufo schrieb damit „Schutzmassnahmen“ statt
  „Schutzmaßnahmen“. Das JSON wird aus der freien Antwort gelesen (`extractJsonObject`).
- **Nachdenken ist aus** (`reasoning_effort: 'none'`). Server, die den Parameter nicht kennen
  (400), bekommen dieselbe Anfrage noch einmal ohne ihn.
- Der Schlüssel steht nie in `GET /admin/settings` (`aiApiKeySet`), im PATCH heißt leer
  „unverändert“. `GET /instance/config` meldet nur `ai: true|false`.
- API-Token erreichen die KI-Routen nicht (Default-Deny, keine `apiScopes`).
