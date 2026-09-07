# Föderiertes Engagement (Likes, Dislikes, Kommentare, Aufrufe)

Wie MeshTube Reaktionen und Kommentare über ActivityPub austauscht — zwischen
zwei MeshTube-Instanzen und, soweit möglich, mit PeerTube.

Die Video-Föderation selbst (Actors, Follows, Announce/Update, Outbox-Backfill)
steht in `CLAUDE.md`; hier geht es nur um das Engagement.

## Zwei Richtungen, zwei Services

| Richtung                                  | Video liegt | Actor ist | Service                           |
| ----------------------------------------- | ----------- | --------- | --------------------------------- |
| Unsere Nutzer reagieren auf FREMDE Videos | remote      | lokal     | `services/remoteInteractions.ts`  |
| Fremde reagieren auf UNSERE Videos        | lokal       | remote    | `services/federatedEngagement.ts` |

Beide Seiten spiegeln den Zustand lokal, damit die Oberfläche ohne Netzzugriff
funktioniert — die Wahrheit liegt aber immer bei der Instanz, auf der das Video
liegt (Origin).

## Was das Video-Objekt mitliefert

`buildVideoObject()` (`services/activitypub.ts`) hängt an jedes Video:

```jsonc
{
  "isShort": false, // mt:isShort
  "likes": "https://…/ap/videos/<id>/likes", // Collection-URLs
  "dislikes": "https://…/ap/videos/<id>/dislikes",
  "shares": "https://…/ap/videos/<id>/shares",
  "comments": "https://…/ap/videos/<id>/comments",
  "likesCount": 12,
  "dislikesCount": 0,
  "commentsCount": 3, // mt:*Count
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

| Route                         | Inhalt                                                          |
| ----------------------------- | --------------------------------------------------------------- |
| `GET /ap/videos/:id/likes`    | `OrderedCollection`, `totalItems` + bis zu 100 Actor-URIs       |
| `GET /ap/videos/:id/dislikes` | dito                                                            |
| `GET /ap/videos/:id/shares`   | leer, aber dereferenzierbar                                     |
| `GET /ap/videos/:id/comments` | `OrderedCollection` → `?page=1` mit eingebetteten Notes         |
| `GET /ap/video-comments/:id`  | einzelne Note (PeerTube holt Notes beim Thread-Auflösen erneut) |

Die Kommentar-Seiten liefern **chronologisch aufsteigend** — sonst sieht ein
synchronisierender Server Antworten vor ihren Eltern und verliert das
Threading. Notes behalten ihre **Original-URI**: ein Kommentar, der von
Instanz B kam, wird mit B's URI ausgeliefert, damit B ihn beim Zurücklesen
wiedererkennt und nicht dupliziert.

Alle Collections hängen an derselben Sichtbarkeitsprüfung wie das Video selbst
(öffentlich + `ready` + veröffentlicht + Kanal nicht gesperrt).

## Eingehende Activities

`handleInboxActivity()` verarbeitet zusätzlich zu Follow/Video:

| Activity                                                        | Wirkung                                                                            |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `Like` / `Dislike` auf `…/ap/videos/<id>`                       | Eintrag in `video_remote_reactions` (eine Reaktion je Actor), Zähler neu berechnet |
| `Undo{Like\|Dislike}`                                           | Reaktion entfernt (nur wenn der Typ passt)                                         |
| `Create{Note}` mit `inReplyTo` = Video oder bekannter Kommentar | Kommentar in `comments` (eine Antwort-Ebene wie lokal)                             |
| `Update{Note}`                                                  | Text nachgezogen                                                                   |
| `Delete` einer Note                                             | Kommentar + Antworten weg (nur durch den Autor)                                    |
| `View`                                                          | `videos.views` + 1 (die sendende Instanz dedupliziert bereits)                     |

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

## Mastodon & andere Microblogs

Mastodon kennt kein Video-Objekt im eigenen Datenmodell, konvertiert `Video`
aber in einen Status (`CONVERTED_TYPES = Image Audio Video Article Page Event`).
Daraus wird `<h2>Titel</h2>` plus der Link aus dem `text/html`-Eintrag unseres
`url`-Arrays — den Rest macht die Vorschaukarte.

**Was ein Mastodon-Nutzer bekommt:**

1. Er sucht `@kanal@instanz.tld` (Group-Actor) oder `@kanal.account@instanz.tld`
   (Person-Actor) und folgt. Beides abonniert denselben Kanal; das `Accept`
   kommt jeweils von genau dem Actor, dem gefolgt wurde — mit einem Accept vom
   falschen Actor bliebe die Anfrage drüben ewig „ausstehend".
2. Bei jeder Veröffentlichung gehen — wie bei PeerTube — **zwei** Aktivitäten
   raus: `Create` vom Person-Actor (legt den Status an) und `Announce` vom
   Kanal-Actor (bringt ihn in die Timeline der Kanal-Follower). Ein Announce
   allein genügt PeerTube, nicht aber Software, die nur Create verarbeitet.
3. Mastodon holt zum Link die Vorschaukarte: OG-Tags der Watch-Seite plus
   oEmbed-Discovery (`<link rel="alternate" type="application/json+oembed">`
   → `/api/v1/oembed`). Weil dort `type: "video"` und ein `<iframe>` auf
   `/embed/:id` steht, zeigt Mastodon einen **Play-Button direkt in der
   Timeline** und spielt das Video im eingebetteten Player ab.
   Voraussetzung ist, dass `/embed/*` von fremden Seiten einbettbar bleibt —
   `hooks.server.ts` lockert dafür `frame-ancestors` und entfernt
   `X-Frame-Options` (nur für diesen Pfad).
4. **Shorts** melden ein hochkantes Format (oEmbed 405×720, Vorschaubild
   720×1280). Mit den 16:9-Standardmaßen quetscht Mastodon das Hochformat in
   eine breite Karte — sichtbar bleibt nur ein briefmarkengroßer Streifen.
   Mastodon cacht Vorschaukarten: für bereits veröffentlichte Posts greift das
   erst, wenn die Karte dort neu geholt wird.
5. Antworten und Favoriten von drüben landen als Kommentar bzw. Like unter dem
   Video (siehe oben) — die Note trägt `inReplyTo` = unsere Video-URI.

**Bewusst KEIN `attachment` am Video-Objekt.** Ein Medien-Anhang würde Mastodon
dazu bringen, unsere Videodatei herunterzuladen und zu spiegeln — und Statuse
mit Medien zeigen in Mastodon **keine** Vorschaukarte mehr. Der Player wäre
damit weg, obwohl er genau das Ziel ist.

## PeerTube: zwei Stolpersteine

- **Kommentare**: PeerTube 6+ liest ausschließlich `commentsPolicy`
  (1 = ENABLED, 2 = DISABLED, 3 = REQUIRES_APPROVAL) und übernimmt den Wert
  ungeprüft (`commentsPolicy: videoObject.commentsPolicy`, ohne Fallback).
  Fehlt das Feld, steht unter jedem föderierten Video „Kommentare sind
  deaktiviert" — und eingehende Kommentare weist PeerTube ab. Wir senden
  deshalb `commentsPolicy: 1` UND das ältere `commentsEnabled: true`.
- **Bestehende Likes** kennt PeerTube nur, wenn es die Activities gesehen
  hat — Zahlen im Video-Objekt übernimmt es beim Update NICHT (die Feldliste
  des Updaters enthält views, aber weder likes noch dislikes). Alles, was vor
  der Aktivierung geliket wurde, fehlt drüben deshalb dauerhaft.
  „Jetzt an Follower föderieren" reicht sie nach (`federateExistingReactions`,
  gedeckelt auf 200); Empfänger deduplizieren pro Actor + Video.
- **Likes**: Die Zahlen der `likes`-Collection liest PeerTube nur beim Import
  bzw. bei einem `Update`. Ein hiesiger Like blieb drüben deshalb unsichtbar,
  obwohl PeerTube-Likes bei uns ankamen. `federateVideoReaction` schickt jede
  Reaktion auf ein lokales Video zusätzlich als `Like`/`Dislike`/`Undo`-Activity
  an die Follower-Inboxen — signiert vom Person-Actor des Reagierenden.

- **`Undo` braucht eine `id` am eingebetteten Objekt.** `isUndoActivityValid`
  reicht `activity.object` an `isBaseActivityValid` weiter, und das verlangt
  `isActivityPubUrlValid(object.id)`. Fehlt sie, wirft `inboxController` die
  ganze Activity im Filter weg — und antwortet trotzdem `204`. Ein
  zurückgenommener Like sah bei uns deshalb wie eine erfolgreiche Zustellung
  aus und blieb drüben ewig stehen. Die Reaktions-URI ist darum STABIL je
  (Actor, Video, Art) statt zufällig: PeerTube legt sie als
  `AccountVideoRate.url` ab und findet die Reaktion beim Undo darüber wieder.

**Nach Änderungen am Video-Objekt** müssen bestehende Videos einmal neu
ausgeliefert werden: Remote-Instanzen aktualisieren Metadaten NUR bei einem
`Update`, ein `Announce` genügt nicht. Studio → Kanal → „Jetzt an Follower
föderieren" schickt deshalb auch für die neuesten 50 Videos ein Update mit.

**Und `updated` muss dabei vorrücken.** Das Feld trug früher immer das
Veröffentlichungsdatum. Eine Gegenstelle erkennt nur daran, dass ihre Kopie
veraltet ist — mit einem statischen Wert blieb sie für immer auf dem Stand des
Erstimports, egal wie oft man neu föderierte. `videos.updated_at` (Migration 0066) hält jetzt die letzte Änderung: gesetzt bei jeder Bearbeitung und beim
manuellen Re-Föderieren.

## Wiedergabe fremder Videos: wenn CORS der Gegenseite kaputt ist

Die Wiedergabe föderierter Videos läuft normalerweise DIREKT gegen die
Quell-Instanz — `remote_videos.hls_url` zeigt auf deren `master.m3u8`, kein
Byte fließt über uns. Das setzt voraus, dass die Gegenseite brauchbare
CORS-Header schickt, denn hls.js holt Playlists und Segmente per XHR.

**Der reale Fall (peertube.heise.de):** Deren nginx setzt
`Access-Control-Allow-Origin: *` — und der dahinterliegende Objektspeicher tut
das ebenfalls. Die Antwort trägt den Header also ZWEIMAL:

```http
Access-Control-Allow-Origin: *
Access-Control-Allow-Origin: *
```

Für den Browser ist das der Wert `*, *`, und der ist ungültig: _„The
'Access-Control-Allow-Origin' header contains multiple values '_, _', but only
one is allowed."_ Die Datei ist per curl einwandfrei abrufbar, im Player bleibt
das Video schwarz. Auf der Instanz selbst fällt das nie auf — dort ist die
Wiedergabe same-origin, CORS greift gar nicht. Andere Instanzen
(framatube.org & Co.) senden den Header genau einmal und funktionieren.

### Der Ausweg: Auslieferung über die eigene Instanz

`GET /api/v1/remote-media/hls?v=…&u=…&e=…&d=…&s=…` holt die Datei serverseitig
(kein CORS) und liefert sie unter eigenem Origin aus. Playlists werden dabei
umgeschrieben: Jede URI — relativ wie absolut — wird gegen die Playlist-URL
aufgelöst und selbst auf den Proxy gezeigt. **Absolute URIs müssen mit**, anders
als bei `rewriteHlsPlaylist` für eigene Medien: PeerTube legt Segmente
regelmäßig auf einer eigenen Objektspeicher-Domain ab, und genau die ist oft die
kaputte Seite. `Range` geht durch und `206`/`Content-Range` kommen zurück —
ohne das spult ein Player bei `#EXT-X-BYTERANGE` ins Leere.

Vier Riegel, weil die abgerufenen Adressen aus FREMDEN Playlists stammen:

1. **Signierte URLs** (`lib/remoteMediaProxy.ts`, HMAC aus `APP_SECRET`,
   12–18 h auf 6-h-Raster wie beim Medien-Token → cachebar). Abgerufen wird nur,
   was dieser Server selbst signiert hat; kein offener Proxy.
2. **Ursprungs-Bindung**: Der Host, von dem die Kette ausging, steckt MIT in der
   Signatur. Ziele außerhalb (kein gleicher Host, keine Subdomain, kein bereits
   bekannter Medien-Host) werden abgelehnt. Ohne das genügte eine Zeile
   `https://opfer.example/4gb.iso` in der Playlist einer abonnierten Instanz,
   um die eigene Leitung zum Downloadbeschleuniger für Dritte zu machen.
   Zusätzlich ein Deckel von 256 MB je Nicht-Playlist-Antwort.
3. **SSRF-Guard**: Ziel muss http(s) sein, ohne eingebettete Zugangsdaten, und
   auf eine öffentliche IP zeigen. Zwei Fallen, die dabei bereits zugeschnappt
   sind:
   - Die IPv6-Prüfung geht über die **16 Bytes**, nicht über Textmuster: Der
     URL-Parser normalisiert `[::ffff:127.0.0.1]` zu `[::ffff:7f00:1]`, eine
     Regex auf die punktierte Schreibweise lief ins Leere — Loopback galt als
     öffentlich. Mit abgedeckt: NAT64 (`64:ff9b::/96`) und 6to4 (`2002::/16`),
     die beide eine IPv4 einbetten; alles außerhalb von Global Unicast
     (`2000::/3`) gilt als nicht öffentlich.
   - Die geprüfte **Adresse wird an die Verbindung gebunden** (`node:http(s)`
     mit eigenem `lookup`), statt den Namen ein zweites Mal aufzulösen. Sonst
     wäre die Prüfung nur eine Absichtserklärung: Ein Angreifer mit eigenem
     Nameserver (TTL 0) lässt den Guard eine öffentliche IP sehen und den Abruf
     `127.0.0.1` — DNS-Rebinding. Host-Header und TLS-SNI bleiben dabei der Name,
     das Zertifikat wird also weiterhin geprüft.
     Redirects verfolgt der Proxy selbst und prüft jeden Hop erneut — bei
     `redirect: 'follow'` käme man mit einem 302 auf `http://169.254.169.254/` an
     die Cloud-Metadaten. In Dev/Test sind private Ziele erlaubt (Mock-Instanzen
     auf 127.0.0.1).
4. **Kein fremdes HTML unter eigener Domain**: Der Content-Type wird auf
   Medientypen eingeschränkt (alles andere → `application/octet-stream`), dazu
   `nosniff` und eine Sperr-CSP. Ohne das könnte eine fremde Playlist auf eine
   HTML-Datei zeigen, die wir dann als `text/html` auf unserem Origin
   ausliefern — fremdes Skript im Kontext der eigenen Sitzung.

Weitergereicht wird ausschließlich `Range`; niemals Cookies, Bearer-Token oder
Referer. Angefordert wird `accept-encoding: identity` — sonst dekomprimiert Node
automatisch, während `content-length` weiter die komprimierte Größe meldet.
Fehlerantworten der Gegenseite werden `no-store` ausgeliefert (ein kurzes 503
eine Stunde lang festzuhalten hieße, dass der Player auch nach der Erholung noch
den Fehler aus dem Browser-Cache liest). Die Tiefe ist auf drei Ebenen begrenzt
(master → variant → Segment), sonst könnte eine Playlist, die sich selbst
listet, im Kreis laufen.

### Wer entscheidet, ob geproxyt wird

`services/remoteMediaHosts.ts`, eine Zeile pro fremdem Medien-HOST (Tabelle
`remote_media_hosts`, Migration 0067) — pro Host, nicht pro Actor: Ob CORS
funktioniert, ist eine Eigenschaft des ausliefernden Servers, und mehrere
Kanäle teilen sich oft dieselbe CDN-Domain.

- **Serverprobe**: Der Server ruft die zuletzt gesehene HLS-URL mit
  `Origin: <PUBLIC_BASE_URL>` ab und bewertet die Antwort GENAU SO wie ein
  Browser (`judgeCorsHeaders`): Komma im Wert ⇒ `duplicate-header`, kein Header
  ⇒ `missing-header`, fremder Origin ⇒ `origin-mismatch`. **Die bloße
  Anwesenheit des Headers genügt als Kriterium nicht** — das war ja der Fehler.
  Ergebnis gilt 24 h; danach wird neu geprüft, damit eine reparierte Instanz von
  selbst wieder direkt ausgeliefert wird. Unerreichbar ⇒ KEIN Urteil (`null`),
  sonst zwingt ein kurzer Aussetzer eine gesunde Instanz dauerhaft auf den Proxy.
- **Meldungen aus dem Player**: `POST /api/v1/remote-media/report` mit der
  Video-ID (die URL nimmt der Server aus der eigenen DB, nicht aus dem Request).
  Jede Meldung stößt eine Neuprüfung an; ab 3 Meldungen wird auch ohne
  Server-Befund geproxyt — Hotlink-Schutz und Geo-Sperren sieht die Probe nicht,
  der Zuschauer schon. **Anmeldung erforderlich, und gezählt wird pro (Host,
  NUTZER)**: „drei Meldungen" heißt drei Zuschauer, nicht drei HTTP-Anfragen.
  Anonym und pro Anfrage gezählt wäre es ein Einzeiler, jede kerngesunde Instanz
  dauerhaft über die eigene Leitung zu zwingen — die Meldung kostet ja unsere
  Bandbreite. Zähler altern nach 24 h aus.
- **Admin** (Föderation → Medien-Auslieferung): pro Host `auto` (Default),
  `always` oder `never`, dazu „Neu prüfen". Instanzweiter Aus-Schalter:
  `remoteMediaProxyEnabled`. Das alles greift auch bei bereits ausgelieferten
  Signaturen — die Proxy-Route fragt bei JEDEM Abruf nach. Ebenso geprüft:
  `federationEnabled` und `federationBlockedDomains`. Eine Moderationssperre,
  die ausgerechnet über die eigene Adresse weiterstreamt, wäre wertlos.

### Was der Client bekommt

Jede Serialisierung eines Remote-Videos liefert zwei Felder (`remoteHlsFields`):
`hlsUrl` = der Weg, den der Player zuerst nimmt, und `hlsFallbackUrl` = die
jeweils andere Variante. Ist der Host noch ungeprüft, geht die erste Auslieferung
direkt raus — mit Proxy-URL als Ausweichquelle, damit der Player **ohne
Rückfrage** umschalten kann. `Player.svelte` und `ShortPlayer.svelte` tun das
bei einem fatalen `NETWORK_ERROR` (und im nativen HLS-Pfad beim `error`-Event
des `<video>`) genau EINMAL und melden es der Instanz. Wiedergabeposition und
Play-Zustand werden dabei mitgenommen — scheitert schon das Manifest, lief nie
etwas, also entscheidet im Shorts-Feed `active`/`autoplay` darüber, ob nach dem
Wechsel gestartet wird. Ohne das bliebe der Short auf dem Poster stehen und sähe
für den Zuschauer kaputt aus, obwohl der Proxy längst liefert. Beim nächsten Zuschauer
steht die Entscheidung dann schon fest.

Nicht betroffen: Thumbnails, Avatare und Banner. `<img>` unterliegt keiner
CORS-Prüfung — die Bilder von Heise laden auch ohne Proxy.

## Wenn nichts ankommt: zuerst die Queue prüfen

Ausgehende Activities laufen über die BullMQ-Queue `ap-delivery`. Sie trägt seit
der Einführung von `REDIS_PREFIX` einen eigenen Namensraum (`<prefix>:bull:…`,
`lib/redisKeys.ts`) — vorher hieß sie schlicht `bull:ap-delivery`, und auf einem
Server, auf dem sich mehrere Anwendungen eine Valkey teilen, ist das ein
Namenskonflikt mit Folgen: Der Worker der Nachbar-App zieht unsere Jobs, findet
in `job.data` seine eigenen Felder nicht und verwirft sie. Bei uns bleibt es
dabei vollkommen still — `deliver()` hat den Job ja erfolgreich eingereiht.

Woran man den Fall erkennt, ohne Logs der Gegenstelle:

- PeerTube legt den Absender-Actor in `checkHttpSignature` an, **bevor** es die
  Signatur prüft. Jede Anfrage, die drüben überhaupt ankommt, hinterlässt also
  eine Actor-Zeile — auch bei ungültiger Signatur. Ist der eigene Person-Actor
  dort unbekannt (`GET /api/v1/accounts/<handle>.account@<domain>` → 404), hat
  die Instanz **nie eine Zustellung von uns gesehen**. Der Fehler liegt dann
  garantiert vor dem Netz.
- `GET /api/v1/server/stats` einer PeerTube-Instanz zählt eingehende Activities
  je Typ (`totalActivityPubLikeMessagesSuccesses`/`…Errors`). Bewegt sich beim
  Klick nichts, wurde die Activity entweder gar nicht zugestellt oder im
  Inbox-Filter verworfen — verarbeitet wurde sie nicht.

## Grenzen

- Kommentar-Likes (`comment_reactions`) föderieren nicht — AP transportiert
  dafür nichts Einheitliches.
- Löscht der Kanal-Inhaber einen föderierten Kommentar, verschwindet er hier
  und aus der Collection; eine Kopie auf einer dritten Instanz bleibt, bis
  diese neu synchronisiert.
- Beide Instanzen brauchen diesen Stand: Gegen eine ältere MeshTube-Version
  bleiben Zähler bei 0 und Kommentare unsichtbar, weil das Video-Objekt dort
  die Collections gar nicht anbietet.
- Boosts (`Announce`) fremder Nutzer auf unsere Videos werden nicht gezählt —
  die `shares`-Collection bleibt leer.
- Damit Mastodon die Vorschaukarte bauen kann, muss die Watch-Seite öffentlich
  erreichbar sein. Hinter einem Login oder auf einer nur lokal erreichbaren
  Instanz bleibt der Post ein nackter Link.
