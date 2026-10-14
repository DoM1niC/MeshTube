# Empfehlungen: Shorts-Feed & „Für dich"

Wie MeshTube entscheidet, welches Video als nächstes kommt — und warum ein
weggewischter Short nicht sofort wieder auftaucht.

## Das Problem vorher

Der personalisierte Shorts-Feed sortierte mit `ORDER BY … random()` und
paginierte mit `LIMIT/OFFSET`. Bei jedem Nachladen würfelte die Datenbank die
komplette Reihenfolge neu — „ab Position 24" war dann kein Weiterblättern,
sondern ein Zufallsschnitt in eine _andere_ Permutation. Folge: Duplikate beim
Nachladen und übersprungene Shorts.

Dazu kam: Ein Short galt erst als „gesehen", wenn der View-Ping feuerte
(nach min(10 s, 25 % Laufzeit)). Wer vorher weiterwischte, hinterließ **keine
Spur** — der Server hielt das Short weiter für ungesehen und stellte es beim
nächsten Aufruf wieder nach vorne.

Und die Startseite („Für dich") kannte überhaupt nur Kanal-Signale: Kandidat war
nur, was auf einem abonnierten oder gelikten Kanal lag. Ein Tag- oder
Kategorie-Interesse konnte also niemals ein Video eines unbekannten Kanals nach
vorne holen.

## Die drei Bausteine

### 1. Auslieferungs-Gedächtnis (`feed_impressions`)

`apps/server/src/services/feedMemory.ts`

Eine Zeile je (Nutzer, Item) hält fest, wann das Item zuletzt ausgeliefert
wurde, in welcher Feed-Sitzung, wie oft insgesamt und was der Client
zurückgemeldet hat (`dwellMs`, `outcome`).

**Ausgeliefert ist nicht gesehen.** Das ist der wichtigste Unterschied im
Datenmodell: Eine Seite enthält 24 Items, der Nutzer wischt vielleicht drei
davon an. Würde die Auslieferung schon eine Sperre auslösen, wäre nach zwei
Feed-Aufrufen die halbe Instanz „verbraucht", obwohl kaum etwas gesehen wurde —
und dann kämen Wiederholungen, weil nichts Frisches mehr übrig ist.

- `lastServedAt` / `servedCount` — was der Server geliefert hat. Steuert **nur**
  die Disjunktheit der Seiten innerhalb einer Sitzung.
- `lastSeenAt` / `seenCount` / `outcome` — was der Nutzer wirklich vor Augen
  hatte, gesetzt ausschließlich durch die Rückmeldung des Clients. **Nur das**
  löst eine Wiedervorlage-Pause aus.

#### Die Wiedervorlage-Leiter

| Was passiert ist                  | Pause   | Profil         | Begründung                        |
| --------------------------------- | ------- | -------------- | --------------------------------- |
| nur ausgeliefert, nie erreicht    | keine   | —              | war nie auf dem Schirm            |
| Durchflug beim Scrollen (< 0,4 s) | keine   | —              | nicht einmal wahrgenommen         |
| **sofort weggewischt (< 2 s)**    | **6 h** | −250/−200/−150 | klares Desinteresse               |
| angesehen, Player lief nie        | 2 h     | —              | Warnschirm / blockiertes Autoplay |
| kurz angeschaut (≥ 2 s, < 90 %)   | 24 h    | +120/+90/+60   | gesehen, nicht zu Ende            |
| durchgelaufen / Schleife          | 7 d     | +800/+600/+400 | vollständig konsumiert            |

„Pause" heißt **später, nicht nie**: Nach Ablauf konkurriert das Item wieder
mit, steht durch den abklingenden Malus aber hinter allem Neuen. Und wenn nichts
Neues mehr da ist, kommt es sofort zurück — lieber eine Wiederholung als ein
leerer Feed. Die Reihenfolge der Wiederholungen ist „am längsten nicht gesehen
zuerst".

Der Profil-Malus beim Wegwischen greift nur, wenn der Player tatsächlich lief:
Bei blockiertem Autoplay konnte der Nutzer nichts beurteilen, die Pause gilt
trotzdem.

Damit kippt die Paginierung von **positionsbasiert** auf **mengenbasiert**:

> Seite k+1 = die besten Kandidaten, die in dieser Sitzung noch nicht
> ausgeliefert wurden.

`recordImpressions()` wird abgewartet, **bevor** die Antwort rausgeht. Alle
Seiten einer Sitzung sind dadurch per Konstruktion disjunkt — unabhängig davon,
wie sortiert wird. Genau das war der Kern des Duplikat-Problems.

Eine **Sitzung** klammert alle Seiten eines Durchwischens. Der Client bekommt
die ID in `session` und schickt sie beim Nachladen zurück. Ohne mitgeschickte ID
(Einstieg, F5, Pull-to-Refresh, alte App-Builds) setzt der Server die **zuletzt
laufende** Sitzung fort (`resumeFeedSession`: gleiche Fläche, gleiche Art
Video/Short, letzte Auslieferung weniger als 2 Stunden her). Erst wenn es keine
gibt, leitet er eine aus Fläche + 2-Stunden-Zeitfenster ab.

Früher galt dort stur das Zeitfenster, und das brach nach jeder Rotation
(Pass 3): Die rotierte Seite läuft unter einer neuen ID, und weil
`feed_impressions` je Item nur **eine** Zeile hat, überschreibt
`recordImpressions` die alte. Das nächste Neuladen fiel trotzdem auf die
Fenster-Sitzung zurück, deren Ausschlussmenge damit „alles außer der letzten
Seite" war — Pass 1 lieferte exakt diese Seite noch einmal. Pull-to-Refresh
auf der Startseite brachte so nur jedes zweite Mal etwas Neues
(`tests/homeRefresh.test.ts`).

**Ausgeschlossen ist alles, was seit Beginn der Sitzung irgendwo ausgeliefert
wurde** — nicht nur, was noch deren `session_id` trägt. `sessionExclusionSql`
liest den Beginn aus der ID (`b:` = Zeitfenster, `r:` = Rotationszeitpunkt,
`sessionStartedAt`) und schließt zusätzlich jede Zeile mit
`last_served_at >= Beginn` aus. Grund ist wieder die eine Zeile je Item: Die
Shorts-Reihe der Startseite (`home`) und der Swipe-Feed (`shorts`)
überschrieben sich gegenseitig die Sitzung. Lieferte der Swipe-Feed die Shorts
aus, die die Reihe gerade gezeigt hatte, galten sie für die Startseite als
„noch nicht dran" und kamen beim nächsten Neuladen wieder; umgekehrt hätte die
Reihe dem Swipe-Feed Duplikate beschert. Bei einem Ranking mit kleiner,
stabiler Spitze (starke Kanal-Interessen, wenige frische Shorts) stand so nach
jedem Neuladen fast dieselbe Reihe da.

Befeuert wurde das vom **Preloading**: Die Short-Karten verlinken auf den
Swipe-Feed, und SvelteKit lud dessen Daten auf dem Handy schon beim ersten
Berühren vor — beim Scrollen, beim Wischen durch die Reihe, beim
Pull-to-Refresh. Jeder Touch lieferte heimlich eine Swipe-Seite (24 Shorts)
aus. Links in den Swipe-Feed laden deshalb nur noch den Code vor
(`#lib/swipeFeedLink.ts`), nie die Daten.

Dazu kam ein reines Browser-Verhalten: Die Reihe rastet per Scroll-Snap ein, und
nach einer Layout-Änderung rastet der Browser wieder auf die Karte ein, an der
die Reihe vorher stand — steckt sie noch in der neuen Reihe, springt die Reihe
dorthin, und links steht derselbe Short wie zuvor. Die Startseite baut die
Reihe deshalb bei jedem Laden neu auf (`{#key data.shorts}`).

Die Sitzungs-Exklusion gilt auch beim erneuten **Einstieg**, nicht nur beim
Blättern — sonst bekäme man beim zweiten Klick auf „Shorts" wieder die Spitze
der Liste. Dass der Feed dadurch nie leer läuft, garantiert Pass 3.

### 2. Interessenprofil (`user_interests`)

`apps/server/src/services/interests.ts`

Jedes Ereignis schreibt ein Delta in **Milli-Punkten** auf drei Dimensionen
fort: Kanal, Kategorie und die Tags des Videos.

| Signal                                       | Kanal | Kategorie | Tag-Basis |
| -------------------------------------------- | ----: | --------: | --------: |
| Abo                                          | +2000 |         — |         — |
| Like                                         | +1200 |      +900 |      +600 |
| vollständig geschaut / Short in der Schleife |  +800 |      +600 |      +400 |
| View-Ping erreicht                           |  +300 |      +240 |      +160 |
| kurz reingeschaut (kein Wisch)               |  +120 |       +90 |       +60 |
| **sofort weggewischt** (< 2 s, Player lief)  |  −250 |      −200 |      −150 |
| Like zurückgenommen                          | −1200 |      −900 |      −600 |
| Dislike                                      | −1500 |     −1000 |      −800 |
| Abo beendet                                  | −2000 |         — |         — |
| „Nicht mehr zeigen" (Kategorie/Tag)          |     — |     −3000 |     −3000 |

Das Tag-Delta wird nach **Spezifität** geteilt: `basis * 2 / (Anzahl Tags + 1)`.
Ein Video mit einem einzigen Tag ist ein deutlich klareres Signal als eines mit
zehn.

Deckel je Profilzeile: `[−3000, +6000]`. Deckel für die Summe aller Terme eines
Videos: `±4000` — ein einzelnes Mega-Signal darf den Feed nicht monothematisch
machen.

**Abklingen** passiert _lazy_ über `updatedAt`: ein Signal verliert linear über
90 Tage seine Wirkung, berechnet mit derselben Ganzzahl-Formel beim Schreiben
(auf der Altlast) und beim Lesen (im Ranking). Es gibt also **keinen Cron-Job**,
der das Profil pflegen müsste.

Bestandsnutzer werden beim ersten Feed-Aufruf einmalig aus Altdaten geseedet
(Likes, letzte 200 Verlaufseinträge, Abos) — Guard: `users.interests_seeded_at`.

### 3. Ranking (`rankedFeed` in `services/videos.ts`)

Ein gemeinsamer Kern für den Shorts-Swipe **und** „Für dich".

```
rang = interesse + frische + beliebtheit
     − impressions-malus − gesehen-malus − reagiert-malus
```

- **frische** — 450 / 250 / 80 für < 2 Tage / < 7 Tage / < 30 Tage
- **beliebtheit** — 300 / 200 / 100 ab 1000 / 100 / 10 Aufrufen (trägt den
  Kaltstart, solange das Profil leer ist)
- **impressions-malus** — 1500 / 800 / 400 / 150 nach < 6 h / 24 h / 3 d / 7 d,
  plus 150 je bisheriger Auslieferung (max. 5), plus 600 bei `outcome = 'skip'`
- **gesehen-malus** — 1500 / 800 / 400 aus `watch_history`
- **reagiert-malus** — 800, wenn schon geliked/disliked („abgehakt")

Sortiert wird in dieser Reihenfolge:

1. **Rang-Fenster** (`rang / 250` bei Shorts, `/ 150` auf der Startseite) —
   alles innerhalb eines Fensters gilt als gleichwertig
2. **Rotation** — am längsten nicht Gesehenes zuerst
3. **Zufall** — löst nur echte Gleichstände auf
4. `publishedAt`, `id` als stabile Tiebreaker

Der Zufall entscheidet also **nie** über Relevanz, sorgt aber dafür, dass der
Feed nicht jeden Tag gleich aussieht. Ohne das Rang-Fenster würde er die
Relevanz kippen, ohne ihn wäre der Feed statisch.

**Drei Durchgänge**, damit eine Seite nie schrumpft und nie leer wird:

| Pass | Bedingungen                                                                                                                                  |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Sitzungs-Exklusion + Wiedervorlage-Pausen + (Shorts) 12-h-Verlaufssperre + 365-Tage-Fenster                                                  |
| 2    | nur die Sitzungs-Exklusion — die Pausen wirken jetzt als Malus, der ganze Kandidatenraum wird **neu gerankt**                                |
| 3    | gar nichts: die Sitzung wird rotiert (neue ID in der Antwort) und die Seite **aufgefüllt**. Wiederholungen sind hier ausdrücklich in Ordnung |

Pass 3 gilt für den **Swipe-Feed auf jeder Seite** — er endet nie. Auf der
**Startseite nur beim Einstieg (Seite 1)**:

- Seite 1 **muss** rotieren dürfen. Die Sitzungs-Exklusion gilt auch beim
  Wiedereinstieg — ohne Rotation wäre der Feed leer, sobald die fortgesetzte
  Sitzung erschöpft ist.
- Ab Seite 2 (Infinite Scroll) darf sie **nicht** rotieren. Eine Grid-Liste kann
  dasselbe Video nicht zweimal zeigen; der Client filtert die Wiederholungen
  weg, die Liste wächst nicht, der Sentinel bleibt im Bild und der
  `IntersectionObserver` löst sofort das nächste Nachladen aus — eine
  Endlosschleife aus Requests, in der nur die Skeleton-Karten flackern und die
  Liste springt. Hier ist eine knappe letzte Seite genau richtig: Sie beendet
  den Scroll. Der Abo-Feed paginiert über Zeitstempel und war nie betroffen.

Pass 3 füllt auf, statt zu ersetzen — die genuin neuen Treffer aus Pass 1/2
bleiben also vorne und der Rest der Seite wird mit dem am längsten nicht
Gesehenen aufgefüllt. Dadurch endet der Swipe-Feed nie und schrumpft nie.

### Kandidaten statt ganzer Katalog (`services/feedCandidates.ts`)

Der Rang braucht je Video rund 20 Unterabfragen (Interessen, Impressionen,
Verlauf, Reaktionen). Früher lief er über **jedes** öffentliche Video der Art
und schnitt erst danach ab — bei 100 000 Videos rund eine Sekunde je „Für
dich", und weil libsql synchron arbeitet, stand so lange der ganze Server. Das
Zeitfenster aus Pass 1 half nicht: Importierte Videos gelten ab Abschluss des
Imports als veröffentlicht, also als frisch.

Jetzt kommen die Kandidaten aus wenigen Index-Abfragen, und alle drei
Durchgänge ranken nur über sie:

| Quelle      | Menge                             | Wozu                                                                       |
| ----------- | --------------------------------- | -------------------------------------------------------------------------- |
| Frische     | die 800 neuesten                  | was gerade kommt                                                           |
| Beliebtheit | die 200 meistgesehenen            | Kaltstart; für alle gleich, 5 Minuten zwischengespeichert                  |
| Profil      | je 30 der 20 stärksten Kanäle     | eine Abfrage je Kanal — Vielfalt muss schon in der Kandidatenmenge stecken |
| Profil      | je 100 der 3 stärksten Kategorien | Themen jenseits der bekannten Kanäle                                       |
| Entdeckung  | 4 × 40 vor zufälligen Zeitpunkten | älterer Bestand kommt wieder vor                                           |

Kleine Instanzen haben so weiterhin den ganzen Katalog im Ranking. Mit
Kategorie-Filter steigen alle Quellen über den Kategorie-Index ein. Die
Gäste-Rotation im Shorts-Feed zieht aus derselben Menge; der Kanal-Lauf liest
den Kanal direkt und bleibt unbegrenzt.

Beliebtheit hat bewusst keinen eigenen Index: `(visibility, status, is_short,
views)` lockte den Planer auf Kanal- und Tag-Seiten in einen Durchlauf über
den ganzen Katalog. Eine sortierende Abfrage alle fünf Minuten ist billiger.

**Abfragepläne ohne Statistik.** SQLite läuft hier ohne `ANALYZE` — mit
Statistik kippten einzelne Seiten ins Gegenteil (Startseite 4 → 137 ms) — und
hält einen Index mit mehr Gleichheitsspalten für selektiver. Gibt eine Liste
den Einstieg vor (Kandidaten, Verlauf, Kanal, Tag), stehen Sichtbarkeit, Status
und Art deshalb nur als **Filter** in der Abfrage: `filterEq()` aus
`lib/sqlFilter.ts` schreibt `coalesce(x, x) = ?` — gleiche Bedeutung, auch in
PostgreSQL, aber kein Index-Einstieg. Sonst ränge der Planer über den breiten
Feed-Index den ganzen Katalog statt der Liste. In `services/videos.ts` wählt
`baseFeedConditions({ entry })` das: `'feed'` (Feed-Index), `'list'` (alles nur
Filter) oder `'channels'` (Kanal + Art über `videos_channel_kind_idx`).

Der Abo-Feed wählt nach Dichte: Bis 5000 abonnierte Videos der Art liest er sie
über die Kanäle, darüber findet der Feed-Index die neuesten schneller. Nur den
Feed-Index zu nehmen, lief bei einem einzigen kleinen, stillen Kanal den ganzen
Katalog ab.

`tests/feedScale.test.ts` legt gut 6000 Videos an, damit diese Wege überhaupt
laufen — die übrigen Test-Instanzen sind dafür zu klein.

### Die Abo-Shorts-Reihe mischt — das Abo-Grid nicht

Die Reihe „Shorts aus deinen Abos" (Startseite, Tab Abos, und `/abos`) lief rein
chronologisch. Ein Kanal, der zehn Shorts am Stück hochlädt, belegte damit alle
zwölf Kacheln, und weil sich an „neueste zuerst" nichts ändert, stand bei jedem
Aufruf exakt dasselbe da. `feedByChannels` mischt deshalb im Reihen-Modus
(`arrangeFor`): größeres Fenster laden (`limit * 6`, max. 120), dann
`arrangeSubscriptionRow` — schon Gesehenes nach hinten, Round Robin über die
Kanäle, 5-Minuten-Rotationstakt.

Zwei Grenzen sind dabei zwingend:

- **Nur die Reihe, nie das Grid.** `arrange` greift ausschließlich bei
  `type=short` und nur ohne Cursor. Das Video-Grid paginiert über
  `coalesce(published_at, created_at)` als Keyset-Cursor — jede Abweichung von
  der monoton fallenden Reihenfolge macht `lt(sortKey, cursor)` bedeutungslos:
  Seiten überlappen, der Client-Dedup wirft alles weg, der Feed endet still
  nach Seite 2. Die gemischte Reihe liefert konsequent `nextCursor: null`.
- **Kein `feed_impressions`.** Die Tabelle hat den Primärschlüssel
  (user_id, item_id), und `recordImpressions` überschreibt `surface`/`session_id`
  per Upsert. Eine Startseiten-Reihe, die dort schriebe, würde die Sitzungs-ID
  eines laufenden Swipe-Feeds überstempeln — `sessionExclusionSql` fand die
  Zeile früher nicht mehr und der Swipe zeigte dasselbe Short ein zweites Mal
  (heute fängt das der Abgleich über `last_served_at` ab, siehe oben). Das
  Gedächtnis der Reihe kommt deshalb aus `watch_history`.

#### Der Swipe-Feed hat kein Ende — auch nicht rechnerisch

`nextCursor` hing anfangs an `items.length >= limit`. Das war für die Startseite
richtig und für den Swipe-Feed falsch:

- Eine Instanz mit **weniger Shorts als einer Seitenlänge** war nach genau einer
  Seite zu Ende — obwohl der Nutzer noch keinen einzigen Short gesehen hatte.
- Auch sonst genügte **eine** knappe Seite (viel im Cooldown, ein Video
  zwischenzeitlich auf privat gestellt), um den Feed endgültig abzuschneiden.

`nextPageCursor()` beantwortet die Frage deshalb je nach Fläche: Die Startseite
darf enden, der Swipe-Feed nicht. Dort gibt es eine nächste Seite, solange die
Instanz **überhaupt** einen sichtbaren Short hat — sind alle durch, rotiert
Pass 3 die Sitzung und liefert sie erneut. Dasselbe gilt für den Gäste-Feed.

Damit das beim Nutzer ankommt, muss der Client die Wiederholungen auch
**annehmen** — siehe „Wiederholungen sind Teil des Feeds" weiter unten.

### Kanal-Einstieg: erst der GANZE Kanal, dann Empfehlungen

Wer auf der Kanalseite ein Short antippt, will die restlichen Shorts **dieses**
Kanals sehen — alle, und in der Reihenfolge, die dort stand, nicht nach fünf
Wischern wieder den globalen Zufallsfeed. `ShortCard` verlinkt auf Kanalseiten
deshalb mit `?channel=<handle>` (plus `&sort=`, wenn die Kanalseite anders als
„Neueste" sortiert ist), der Shorts-Feed reicht den Lauf beim Nachladen weiter,
und `channelRunPage()` liefert den Kanal-Teil jeder Seite.

Der Kanal-Teil ist bewusst **weder gerankt noch mengenbasiert**, sondern
**positionsbasiert**: feste Sortierung der Kanalseite + `OFFSET`.

- **Reihenfolge** = exakt die der Kanalseite (`channelSortOrder()`, identisch
  mit `listChannelVideos`): `newest` | `popular` | `oldest`.
- **Start hinter dem angetippten Short** (`channelAnchor`): Dessen Position
  zählt `anchorSideSql(…, 'before')` aus. Am Listenende läuft der Lauf **um**,
  damit wirklich alle Shorts des Kanals drankommen — egal, wo man eingestiegen
  ist. Der Anker selbst läuft ja bereits und kommt nicht noch einmal.
- **Position statt Gedächtnis:** Der Server schickt mit jeder Antwort
  `channelCursor` zurück, der Client mit der nächsten Seite wieder hin.
  `channelCursor: null` heißt „Kanal ist durch". Genau hier lag der alte Fehler:
  Der Kanal-Vorrang zog seine Kandidaten aus demselben Ranking wie der übrige
  Feed — mit Sitzungs-Sperre, Cooldowns, Impressions-Malus und Zufall. Wer den
  Kanal vorher schon im Feed hatte, bekam nur noch die paar übrig gebliebenen
  Shorts und danach globale Empfehlungen. Ein Kanal mit 200 Shorts war nach
  fünf Wischern vorbei.
- Fehlt `channelCursor` (ältere App-Builds), wird er aus der **Seitennummer**
  abgeleitet — sonst begänne jede Seite wieder am Kanalanfang.
- **Keine Umsortierung** durch `arrangeFeedPage()` — Kanal-Vielfalt und
  Entdeckungsquote wären hier genau das Gegenteil des Gewünschten. Föderiertes
  wird ebenfalls nicht eingestreut.
- Ist der Kanal **durchgespielt**, füllt derselbe Aufruf den Rest der Seite mit
  den normalen Empfehlungen auf; danach läuft der Feed komplett normal weiter.
  Der `channel`-Parameter verschwindet aus der URL, sobald der Feed den Kanal
  verlassen hat (ein geteilter Link soll keinen fremden Kanal-Lauf starten) —
  das Nachladen dagegen hängt am `channelCursor` des Servers, nicht am gerade
  sichtbaren Short. Ein einzelner Fremd-Treffer auf der Übergangsseite hat den
  Lauf früher mitten im Kanal endgültig abgeräumt.
- **Gäste** laufen denselben Weg: `listGuestShortsFeed()` ruft dasselbe
  `channelRunPage()` auf. Ihre Ausschlussliste (localStorage) gilt für den
  Kanal-Teil NICHT — sie soll Wiedergänger im globalen Feed verhindern, nicht
  Lücken in einen gezielt geöffneten Kanal reißen.
- Ein unbekannter oder gesperrter Kanal im Parameter wird ignoriert, der Feed
  läuft dann einfach normal.

Auf der **Watch-Seite** gab es die Kanal-Kette schon (`nextInChannel`), sie
endete aber im Nichts: War der Kanal durch, stoppte die Wiedergabe. Die Kette
ist jetzt Warteschlange → nächstes Kanal-Video → **erste Empfehlung**.

Den Nachfolger sucht seit dem Kanal-Lauf der Server
(`GET /channels/:handle/videos/next?after=…`, Service `findNextChannelVideo()`).
Vorher lud die Seite nur die **erste Seite** der Kanalliste und suchte das
laufende Video darin — bei einem Kanal mit 200 Videos war ab Video 25 Schluss:
Das laufende Video stand nicht in der Liste, und der Abspann sprang mitten im
Kanal in die globalen Empfehlungen. Einen Umlauf gibt es hier bewusst **nicht**
— die Watch-Seite kennt keinen Einstiegspunkt, ein Umlauf liefe endlos im
Kreis, statt in die Empfehlungen überzugehen.

### Diversität und Entdeckung

Nach der Query sortiert `arrangeFeedPage()` in TypeScript nach:

- **Kanal-Vielfalt** — höchstens 2 Videos desselben Kanals direkt hintereinander,
  höchstens ein Viertel der Seite pro Kanal
- **Entdeckungsquote** — mindestens 25 % (Shorts) bzw. 15 % (Startseite) der
  Seite ohne Profiltreffer. Ohne neue Themen bekommt das Profil keine neuen
  Signale, und der Feed verengt sich zur Filterblase.

Gewählt wird dabei immer der **bestplatzierte Kandidat, der noch passt**: erst
mit beiden Regeln, dann nur mit der Abstandsregel, zuletzt ohne. Die erste
Fassung hat stattdessen ab dem ersten Engpass in einem Rutsch „aufgefüllt" — und
dieser Rest ignorierte beide Regeln komplett. Sobald die Kandidatenmenge dünn
wurde (kleine Instanz, viel im Cooldown, Pass-3-Refill), war die halbe Seite ein
einziger Kanal am Stück. Aufgegeben wird jetzt kandidatenweise, nicht für den
ganzen Rest der Seite.

#### Vielfalt muss schon in der Kandidatenmenge stecken

Eine Umsortierung kann nur verteilen, was in der Menge drin ist. Steht ein Kanal
stark im Profil, sortiert die Query seine Shorts aber geschlossen nach vorne und
belegt damit alle `limit * 2 + 8` Plätze — dann hilft die beste Regel nichts
mehr. `runPass()` lädt deshalb nach, sobald einzelne Kanäle mehr als die halbe
Kandidatenmenge belegen: dieselbe Query, nur ohne diese Kanäle. Beide Läufe
werden anschließend wieder in **eine** Rangfolge gebracht (Rang-Fenster →
Rotation, stabil über den ursprünglichen Index, damit der Zufall aus der Query
erhalten bleibt).

Zwei Bedingungen halten das billig: Der Nachlauf passiert nur im Engpass, und er
ist derselbe indizierte Zugriff mit einem `not in`.

## Rückmeldung des Clients

`POST /api/v1/feed/engagement` (gebündelt, max. 50 Ereignisse)

```jsonc
{
  "events": [
    {
      "videoId": "…",
      "dwellMs": 1400,
      "playedMs": 900,
      "loops": 0,
      "durationSeconds": 28,
      "remote": false,
    },
  ],
}
```

Der Shorts-Feed puffert die Ereignisse und schickt sie bei ≥ 8 Einträgen,
spätestens nach 5 s sowie bei `visibilitychange`/`pagehide`.

Daraus leitet der Server das Ergebnis ab:

- `loops ≥ 1` oder `playedMs ≥ 90 %` → **complete**
- `playedMs = 0` → **none** (der Player lief nie: blockiertes Autoplay, offener
  Warnschirm, Kommentar-Sheet — das ist keine Ablehnung, nur eine Impression)
- `dwellMs < 2000` → **skip**
- sonst → **watch**

Ein einmal erreichtes Ergebnis wird **nie herabgestuft** — Zurückwischen
verwandelt ein „vollständig geschaut" nicht in ein „weggewischt". Und nur beim
echten Aufstieg wird das Profil fortgeschrieben (kein Dauerfeuer bei Loops).

Gäste bekommen `200 OK`, ohne dass etwas geschrieben wird.

## Wiederholungen sind Teil des Feeds (Client)

`apps/web/src/routes/shorts/[[id]]/+page.svelte`

Der Server liefert nach der Rotation bewusst Bekanntes noch einmal. Der Client
hat das als „Sicherheitsnetz" weggefiltert (`new Set(items.map(v => v.id))`) —
und genau daran blieb der Feed hängen:

1. Die Antwort bestand nur aus schon bekannten IDs.
2. `items` wuchs also nicht.
3. Damit blieb die Bedingung des Nachlade-Effekts (`activeIndex < items.length - 3`)
   erfüllt, er feuerte sofort wieder — der Client fragte in einer Endlosschleife
   Seiten ab, während der Nutzer am letzten Short klebte.

Deshalb bekommt jeder Listeneintrag jetzt einen eigenen `feedKey` statt der
Video-ID als `{#each}`-Schlüssel — dieselbe ID darf mehrfach in der Liste
stehen. Gefiltert wird nur noch gegen die **letzten 24 Einträge**, damit ein
Short nicht unmittelbar hintereinander zweimal kommt; bliebe dabei nichts übrig,
wird die Seite unverändert angehängt.

Zwei Riegel dazu:

- Eine **leere** Antwort beendet das Nachladen (`nextCursor = null`) — sonst
  wäre die Endlosschleife nur verschoben.
- Ein **Fehlschlag** beendet den Feed nicht mehr dauerhaft. `loadFailed` wurde
  nie zurückgenommen: Ein einziger Netz-Aussetzer hat den Rest der Sitzung
  gekostet. Jetzt bis zu drei Versuche mit wachsendem Abstand, und jeder Wisch
  gibt wieder frei.

## Datenschutz

Das ist ein Tracking-Log, entsprechend gibt es überall einen Ausgang:

- **Verlauf löschen** (`DELETE /api/v1/history[/:videoId]`) räumt die
  Impressionen mit ab — sonst löscht jemand den Verlauf und bekommt die Videos
  wegen des Cooldowns trotzdem nicht wieder.
- **`DELETE /api/v1/users/me/interests`** verwirft Profil _und_ Gedächtnis.
  UI: Einstellungen → Privatsphäre → „Empfehlungen zurücksetzen".
- Nutzer löschen räumt beide Tabellen per `ON DELETE cascade`.
- Impressionen älter als 30 Tage werden beim Feed-Einstieg (Seite 1) entsorgt —
  auch ohne Valkey/Queue. Die inaktiver Konten räumt zusätzlich der stündliche
  Job `retention` (`services/retention.ts`).

## PostgreSQL (Phase 9)

Bewusst vermieden: `json_each`, `pow()`, Skalar-`max()/min()` (gibt es in
PostgreSQL nicht), Fließkomma-Arithmetik, partielle Indizes. Alles rechnet mit
Ganzzahlen und `CASE`.

Die einzige Dialekt-Stelle ist `apps/server/src/lib/sqlRandom.ts`.

## Gäste (nicht angemeldet)

Ohne Konto gibt es kein Profil und kein serverseitiges Gedächtnis. Der Feed war
deshalb strikt chronologisch — und lieferte bei **jedem** Einstieg exakt
dieselben Shorts in exakt derselben Reihenfolge. Für einen Swipe-Feed ist das
unbrauchbar.

`listGuestShortsFeed()` ersetzt das: Sortierung nach Frische-Fenster und danach
zufällig, plus ein Gedächtnis, das der **Client** führt
(`#lib/shortsSeen.ts`, localStorage `mt_shorts_seen`, 6 h TTL, max. 250 IDs) und
als `exclude=<ids>` mitschickt. Ist alles ausgeschlossen, wird ohne
Ausschlussliste aufgefüllt.

Kein Profil heißt aber auch: keine Tag-/Kategorie-Erkennung. Wer Empfehlungen
will, muss angemeldet sein.

## Wenn Videos keine Tags und keine Kategorie haben

Dann kann das Profil nur über den **Kanal** lernen — Kategorie- und
Tag-Gewichte bleiben leer, und zwei Videos unterschiedlicher Themen auf
demselben Kanal sind für das Ranking nicht unterscheidbar. Der Feed
funktioniert, ist aber deutlich stumpfer.

Das ist der Normalfall auf einer Instanz, die per yt-dlp importiert: Tags kommen
aus den Quell-Metadaten mit, eine Kategorie nicht. Damit ein einziger Kanal den
Feed nicht kapert, gibt es zwei Gegengewichte:

- Der **Kanal-Term ist eigens gedeckelt** (`CHANNEL_SCORE_CAP = 2500`, gegenüber
  `SCORE_CAP = 4000` für die Summe). Ohne das schöpfte ein abonnierter,
  mehrfach gelikter Kanal den Gesamtdeckel allein aus und stand rund 16
  Rang-Fenster vor allem anderen — Frische (450) und Beliebtheit (300) kamen
  dagegen nicht an. Ein Lieblingskanal führt weiterhin deutlich, aber Kategorie
  und Tags können ihn überholen, und mehrere ähnlich gewichtete Kanäle landen im
  selben Rang-Fenster, wo Rotation und Zufall sie mischen dürfen.
- Die **Kanal-Vielfalt greift ohne jede Inhaltskenntnis** — sie ist deshalb
  genau dann die letzte Verteidigungslinie, wenn es keine Metadaten gibt (siehe
  „Vielfalt muss schon in der Kandidatenmenge stecken").

Zum Nachsehen, wie viel Signal eine Instanz überhaupt hergibt:

```sql
select
  count(*)                                                      as videos,
  sum(case when category_id is not null then 1 else 0 end)      as mit_kategorie,
  (select count(distinct video_id) from video_tags)             as mit_tags
from videos where status = 'ready' and visibility = 'public';
```

Beim yt-dlp-Import werden Tags aus den Quell-Metadaten übernommen, eine
Kategorie aber nicht — die muss im Studio gesetzt werden.

## Grenzen

- Föderierte Shorts werden weiterhin in der Route eingestreut (nur auf Seite 1)
  und respektieren den 6-h-Cooldown, sind aber nicht Teil des Rankings.
- Zwei Tabs/Geräte desselben Nutzers setzen beim Einstieg dieselbe laufende
  Sitzung fort. Tab B sieht die Items aus Tab A deshalb nicht — inhaltlich
  richtig, kann sich aber wie „weniger Auswahl" anfühlen. Pass 2/3 verhindern
  einen leeren Feed.
- `POST /feed/engagement` ist eine Selbstauskunft des Clients. Sie beeinflusst
  **nur** das eigene Profil — keine öffentlichen Zähler, keine Views, kein
  Trending. Zusätzlich zod-validiert, gedeckelt und rate-limitiert.
