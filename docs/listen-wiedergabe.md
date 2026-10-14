# Aus Listen abspielen (Playlist, Tag, Suche)

Wer in einer Liste ein Video antippt, will die **Liste** sehen — in ihrer
Reihenfolge. Früher ging es nach dem ersten Video wie immer weiter: auf der
Watch-Seite mit dem nächsten Video desselben Kanals und danach den
Empfehlungen, im Shorts-Feed mit dem personalisierten Feed. Jetzt spielen
Playlists (auch „Später ansehen"), Tag-Seiten und Suchergebnisse der Reihe nach.

## Bedienung

- **Playlist:** „Alle abspielen" startet beim ersten Eintrag. Eine Playlist mit
  Videos UND Shorts bekommt zwei Knöpfe — „Videos abspielen" und „Shorts
  abspielen" —, weil beide getrennt laufen (siehe unten). Jeder Eintrag der
  Liste startet ebenfalls die Playlist, ab sich selbst.
- **Später ansehen:** „Alle abspielen" in der Überschrift; die Karten starten
  die Liste ab sich selbst (zuletzt Hinzugefügtes zuerst, wie die Seite).
- **Tag-Seite** (`/tag/<name>`): Shorts als Reihe, Videos als Raster (vorher ein
  gemischtes Raster, in dem Shorts als normale Videos liefen). „Alle abspielen"
  beginnt beim neuesten Video — gibt es keine, beim neuesten Short.
- **Suche:** Die Trefferkarten spielen die Trefferliste ab — dieselbe Suche mit
  denselben Filtern, in der Reihenfolge der Seite (lokale Treffer, darunter die
  föderierten).

Auf der Watch-/Remote-Seite steht die Liste oben in der rechten Spalte (schmal
und im Kinomodus eingeklappt unter der Aktionszeile, mit „Als Nächstes: …"):
Titel, Position (`3 / 12`), alle Einträge mit dem laufenden markiert. ✕
verlässt die Liste — danach gilt wieder das normale „Weiter".

## Was „Weiter" bedeutet

| Taste / Ereignis | In einer Liste               | Am Listenende / ohne Liste                              |
| ---------------- | ---------------------------- | ------------------------------------------------------- |
| Autoplay (Ende)  | nächster Eintrag der Liste   | Warteschlange → nächstes Kanal-Video → erste Empfehlung |
| ⏭                | nächster Eintrag der Liste   | Verlauf-Vorwärts → Warteschlange → Kanal → Empfehlung   |
| ⏮                | vorheriger Eintrag der Liste | vorheriges Video im Verlauf                             |

- Die Liste geht **vor** der Warteschlange: Die Warteschlange liegt im
  localStorage und kann Tage alt sein — wer „Alle abspielen" drückt, will
  keinen alten Eintrag dazwischen. Das Warteschlangen-Panel startet ihre
  Einträge jederzeit per Klick.
- Kein Umlauf auf der Watch-Seite: Wer beim dritten Eintrag einsteigt, spielt
  ab dort bis zum Ende (wie YouTube); die Einträge davor stehen im Panel.
- Watch Party: Weiter geht es wie immer nur beim Gastgeber, die anderen folgen.

## Shorts

Normale Videos laufen auf der Watch-/Remote-Seite, Shorts im Swipe-Feed — jede
Seite spielt nur die Einträge ihrer Art. Das Panel einer gemischten Liste
bietet deshalb „N Shorts dieser Liste abspielen".

Im Swipe-Feed läuft die Liste wie der Kanal-Einstieg: ab dem angetippten Short
bis zum Listenende, dann die davor (Umlauf) — erst danach der normale Feed.
Der Loader baut diesen Lauf selbst; die erste Seite des normalen Feeds holt
das Nachladen erst, wenn die Liste fast durch ist (Seitenzählung ab 0,
`nextCursor` nur als Merker). So liefert der Server nichts aus
(`feed_impressions`), bevor es wirklich dran ist. Hat der Feed die Liste
verlassen, fällt der Parameter aus der URL — ein geteilter Link startet dann
keinen Lauf durch eine Liste, mit der das Short nichts zu tun hat.

## Technik

- Die Liste reist als URL-Parameter mit: `?list=<playlistId>` (auch
  `list=watch-later`), `?tag=<name>`, `?search=<Query-String der Suchseite>`.
  Neuladen und geteilte Links behalten sie. Helfer: `#lib/playContext.ts`
  (`withPlayContext`, `playItemHref`, `stripPlayContext`); die Karten
  (`VideoCard`, `ShortCard`, `RemoteVideoCard`) nehmen den Kontext als Prop.
- Die Zielseite lädt die Liste über dieselben Endpunkte wie die Listen-Seiten,
  mit den Rechten des Betrachters — kein Server-Zustand. Watch-/Remote-Loader
  laden sie parallel zu den übrigen Daten (`loadPlayList`), das Panel steht
  also schon im Server-Bild. Die Einträge sind dafür bewusst schlank
  (`PlayItem`: ID, Titel, Bild, Dauer, Kanalname) — volle PublicVideos samt
  Beschreibung wären bei einer großen Tag-Liste Hunderte kB im HTML. Der
  Shorts-Lauf braucht die vollen Objekte (`loadShortsRun`).
- Zwischengespeichert wird **nur im Browser** (5 Minuten): Auf dem Server teilen
  sich alle SSR-Anfragen ein Modul — ein Cache dort gäbe die private Playlist
  des einen an den nächsten weiter. Playlist- und „Später ansehen"-Seite
  verwerfen den Cache, sobald sich ihre Einträge ändern (`forgetPlayList`).
- Tag-Listen kommen seitenweise (`GET /api/v1/tags/:name/videos?type=video|short`,
  50 je Seite, höchstens 400 Einträge). Die Watch-Seite lädt nur so weit, bis
  das laufende Video samt Nachfolger drin ist; steht es am Ende der geladenen
  Seiten, holt sie die nächste — jede Seite einmal von selbst (sonst drehte ein
  scheiternder Abruf eine Schleife), danach per „Mehr laden" im Panel.
- Eine Liste gilt nur, solange das laufende Video darin steht. Ist es nicht
  (mehr) enthalten — aus der Playlist entfernt, jenseits der 400 —, läuft alles
  wie ohne Liste.
- Föderierte Shorts hinter `/remote/:id` leitet der Loader samt Kontext in den
  Swipe-Feed weiter.
- **Auf dem Fernseher**: Wer aus einer Liste castet (Link-Navigation,
  Cast-Knopf, Kopfleiste, Shorts-Menü), schickt sie mit (`playContextQuery` →
  `list` am `load`-Befehl, docs/cast.md). Der Fernseher spielt sie dann selbst
  der Reihe nach weiter — mit seiner eigenen Anmeldung.
