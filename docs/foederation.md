# Föderiertes Engagement (Likes, Dislikes, Kommentare, Aufrufe)

Wie MeshTube Reaktionen und Kommentare über ActivityPub austauscht — zwischen
zwei MeshTube-Instanzen und, soweit möglich, mit PeerTube.

Die Video-Föderation selbst (Actors, Follows, Announce/Update, Outbox-Backfill)
steht in `CLAUDE.md`; hier geht es nur um das Engagement.

## Zwei Richtungen, zwei Services

| Richtung | Video liegt | Actor ist | Service |
| --- | --- | --- | --- |
| Unsere Nutzer reagieren auf FREMDE Videos | remote | lokal | `services/remoteInteractions.ts` |
| Fremde reagieren auf UNSERE Videos | lokal | remote | `services/federatedEngagement.ts` |

Beide Seiten spiegeln den Zustand lokal, damit die Oberfläche ohne Netzzugriff
funktioniert — die Wahrheit liegt aber immer bei der Instanz, auf der das Video
liegt (Origin).

## Was das Video-Objekt mitliefert

`buildVideoObject()` (`services/activitypub.ts`) hängt an jedes Video:

```jsonc
{
  "isShort": false,                                   // mt:isShort
  "likes":    "https://…/ap/videos/<id>/likes",       // Collection-URLs
  "dislikes": "https://…/ap/videos/<id>/dislikes",
  "shares":   "https://…/ap/videos/<id>/shares",
  "comments": "https://…/ap/videos/<id>/comments",
  "likesCount": 12, "dislikesCount": 0, "commentsCount": 3  // mt:*Count
}
```

Warum beides? PeerTube kennt nur die Collection-URLs und crawlt sie. Ein
MeshTube-Empfänger liest stattdessen die Zahlen direkt aus dem Objekt und spart
damit drei HTTP-Fetches je Video — bei einem Backfill über 30 Videos sind das
90 Anfragen weniger.

Der `mt:`-Namespace (`https://meshtube.eu/ns#`) ist im `@context` deklariert.
Er muss nicht auflösbar sein; fremde Software ignoriert unbekannte Terme.

### `mt:isShort` — die Video-Art

AP und PeerTube kennen kein Short-Konzept. Ohne dieses Feld muss die
Gegenstelle nach der Dauer raten (`shortMaxSeconds`) — ein bewusst als „Video"
markierter 40-Sekünder landete drüben dann im Shorts-Feed. Deshalb:

- **Senden:** `isShort` = der gespeicherte, vom Uploader bestimmte Wert
  (`videos.shortPreference` → `videos.isShort`).
- **Empfangen** (`upsertRemoteVideo`): Ist `isShort` ein Boolean, gilt es —
  auch `false` bei kurzen Videos. Fehlt es (PeerTube & Co.), greift weiterhin
  die Dauer-Regel.

Bereits importierte Remote-Videos werden beim nächsten Refresh korrigiert
(Kanalseite öffnen, `POST /subscriptions/refresh` oder der 30-Minuten-Job).

## Endpunkte der Origin

| Route | Inhalt |
| --- | --- |
| `GET /ap/videos/:id/likes` | `OrderedCollection`, `totalItems` + bis zu 100 Actor-URIs |
| `GET /ap/videos/:id/dislikes` | dito |
| `GET /ap/videos/:id/shares` | leer, aber dereferenzierbar |
| `GET /ap/videos/:id/comments` | `OrderedCollection` → `?page=1` mit eingebetteten Notes |
| `GET /ap/video-comments/:id` | einzelne Note (PeerTube holt Notes beim Thread-Auflösen erneut) |

Die Kommentar-Seiten liefern **chronologisch aufsteigend** — sonst sieht ein
synchronisierender Server Antworten vor ihren Eltern und verliert das
Threading. Notes behalten ihre **Original-URI**: ein Kommentar, der von
Instanz B kam, wird mit B's URI ausgeliefert, damit B ihn beim Zurücklesen
wiedererkennt und nicht dupliziert.

Alle Collections hängen an derselben Sichtbarkeitsprüfung wie das Video selbst
(öffentlich + `ready` + veröffentlicht + Kanal nicht gesperrt).

## Eingehende Activities

`handleInboxActivity()` verarbeitet zusätzlich zu Follow/Video:

| Activity | Wirkung |
| --- | --- |
| `Like` / `Dislike` auf `…/ap/videos/<id>` | Eintrag in `video_remote_reactions` (eine Reaktion je Actor), Zähler neu berechnet |
| `Undo{Like\|Dislike}` | Reaktion entfernt (nur wenn der Typ passt) |
| `Create{Note}` mit `inReplyTo` = Video oder bekannter Kommentar | Kommentar in `comments` (eine Antwort-Ebene wie lokal) |
| `Update{Note}` | Text nachgezogen |
| `Delete` einer Note | Kommentar + Antworten weg (nur durch den Autor) |
| `View` | `videos.views` + 1 (die sendende Instanz dedupliziert bereits) |

**Sicherheit:** Diese Aktivitäten kommen von Actors, denen hier niemand folgt —
die Follow-Bedingung der Video-Verarbeitung greift also nicht. Stattdessen
gilt: `activity.actor` muss dem per HTTP-Signatur geprüften Absender
entsprechen (`isSelfSigned`), und bei Notes muss `attributedTo` derselbe Actor
sein. Sonst könnte eine Instanz mit gültigem Schlüssel im Namen fremder Konten
kommentieren. Notes werden nur **inline** verarbeitet; für eine bloße URI
würden wir sonst ungeprüft fremde Hosts abrufen.

## Datenmodell

- `comments`: `user_id` ist **nullable**. Föderierte Kommentare tragen
  stattdessen `remote_actor_id`, `remote_uri` (AP-Note-ID, unique → Dedup) und
  `author_name`. Ein Thread mischt also lokale und fremde Autoren in einer
  Tabelle — Threading, Sortierung und Zähler funktionieren dadurch unverändert.
- `video_remote_reactions` (`video_id` + `remote_actor_id`): Likes/Dislikes von
  drüben. Getrennt von `video_reactions`, weil dort ein lokaler Nutzer Pflicht
  ist.
- `videos.likesCount/dislikesCount` = lokale + föderierte Reaktionen
  (`refreshVideoReactionCounters`), `commentsCount` = alle Zeilen in `comments`.

In der Oberfläche erscheinen föderierte Autoren mit `@instanz.tld` hinter dem
Namen (Watch-Seite und Studio → Kommentare).

## Wann Daten aktuell werden

- **Kommentar von hier → Follower-Instanzen:** sofort per `Create`-Push
  (`federateLocalComment`, nebenläufig — das Kommentieren wartet nicht darauf).
- **Like/Kommentar von dort → hier:** sofort über die Inbox.
- **Zähler eines fremden Videos → hier:** beim Öffnen der Wiedergabe-Seite
  (`refreshRemoteVideo`, höchstens einmal pro Minute und Video, 4-Sekunden-
  Deckel) sowie beim Kommentar-Sync und dem 30-Minuten-Scheduler.
- **Kommentare eines fremden Videos → hier:** `syncRemoteComments` beim Öffnen
  der Kommentarliste (60-Sekunden-Drosselung, erste 40 Notes). War die
  Collection vollständig auf einer Seite, werden drüben gelöschte Kommentare
  hier ebenfalls entfernt; eigene Kommentare bleiben immer stehen.

## Grenzen

- Kommentar-Likes (`comment_reactions`) föderieren nicht — AP transportiert
  dafür nichts Einheitliches.
- Löscht der Kanal-Inhaber einen föderierten Kommentar, verschwindet er hier
  und aus der Collection; eine Kopie auf einer dritten Instanz bleibt, bis
  diese neu synchronisiert.
- Beide Instanzen brauchen diesen Stand: Gegen eine ältere MeshTube-Version
  bleiben Zähler bei 0 und Kommentare unsichtbar, weil das Video-Objekt dort
  die Collections gar nicht anbietet.
