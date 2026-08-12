# API-Token

Persönliche Zugriffstoken, mit denen ein Programm (Bot, Skript, Stream-Deck)
im Namen eines Nutzers arbeitet — typischer Fall: den Stream-Titel beim
Spielwechsel automatisch ändern.

Verwaltung + kopierbare Beispiele: **Einstellungen → API-Token**
(`/settings/api-tokens`). Die Beispiele dort sind bereits auf die eigene
Instanz-URL zugeschnitten.

## Kernregeln

- Ein Token gehört einem **Nutzer** und erbt dessen Rechte. Er kann nie mehr
  als der Nutzer selbst — nur weniger.
- Der Klartext (`mta_…`) ist **nur einmal** sichtbar, direkt nach dem Erzeugen.
  In der DB liegt ausschließlich sein SHA-256-Hash (`api_tokens.tokenHash`).
- Ein gesperrtes Konto entwertet alle seine Token sofort — ohne dass sie
  einzeln widerrufen werden müssten.
- Höchstens 20 Token pro Konto; optional mit Ablaufdatum.

## Verwendung

```
Authorization: Bearer mta_…
```

Derselbe Header, den auch die Capacitor-App für Session-Token nutzt. Der
Auth-Hook unterscheidet die beiden am Präfix `mta_` (siehe
`looksLikeApiToken` in `services/apiTokens.ts`).

## Scopes

| Scope            | Erlaubt                                                                  |
| ---------------- | ------------------------------------------------------------------------ |
| `live:read`      | Stream-Infos, Live-Status, Zuschauerzahl, Statistik, Kreis-Mitglieder    |
| `live:write`     | Titel/Kategorie/Tags/Aufnahme/Zugriffsschutz ändern, Stream-Key rotieren |
| `videos:read`    | Videos auflisten und lesen                                               |
| `videos:write`   | Video-Metadaten ändern                                                   |
| `channels:read`  | Kanäle und ihre Metadaten lesen                                          |
| `channels:write` | Kanal-Name, Beschreibung, Links ändern                                   |
| `upload:write`   | Video-Entwürfe anlegen, Videos/Kanäle per URL importieren                |

## Default-Deny — das Sicherheitsmodell

Eine Route ist für Token **nur** erreichbar, wenn sie über
`config.apiScopes` ausdrücklich zustimmt:

```ts
app.patch(
  '/live/studio/:channelId',
  { preHandler: app.requireAuth, config: { apiScopes: ['live:write'] } },
  handler,
);
```

Fehlt die Angabe, antwortet der Hook in `plugins/auth.ts` mit
`403 TOKEN_NOT_ALLOWED`.

**Diese Richtung ist der ganze Punkt.** Andersherum (alles offen, Ausnahmen
sperren) würde jeder künftig hinzugefügte Endpunkt — löschen, übertragen,
moderieren, Admin — stillschweigend für sämtliche bestehenden Token aufgehen.
So ist eine neue Route automatisch nur per Session erreichbar, bis sich jemand
bewusst dagegen entscheidet.

Ausdrücklich **nicht** per Token erreichbar: Löschen, Kanal-Übertragung,
Bearbeiter-/Moderatoren-Verwaltung, Meldungen, der gesamte Admin-Bereich —
und die Token-Verwaltung selbst (ein entwendeter Token könnte sich sonst
verlängern oder einen mächtigeren ausstellen; der Widerruf wäre wertlos).

## Kanal-Einschränkung

Ein Token kann auf bestimmte Kanäle festgelegt werden (leer = alle Kanäle des
Nutzers, auch künftige). Durchgesetzt wird das in `assertChannelEditor`
(`services/channels.ts`) — dem gemeinsamen Nadelöhr aller kanalgebundenen
Schreibaktionen. Läge die Prüfung in den Routen, wäre sie beim nächsten neuen
Endpunkt vergessen; der Token wird über den Request-Kontext
(`lib/requestContext.ts`) dorthin gereicht, ohne dass 40 Aufrufstellen ein
weiteres Argument durchschleifen müssten.

Verstoß ⇒ `403 CHANNEL_NOT_IN_TOKEN`.

## Fehlercodes

| Code                   | Bedeutung                                           |
| ---------------------- | --------------------------------------------------- |
| `TOKEN_NOT_ALLOWED`    | Endpunkt ist für Token gesperrt (nur mit Anmeldung) |
| `MISSING_SCOPE`        | Dem Token fehlt das nötige Recht                    |
| `CHANNEL_NOT_IN_TOKEN` | Token ist auf andere Kanäle eingeschränkt           |

## Betrieb

- Auflösung ist 30 s gecacht (`resolveApiToken`) — API-Clients pollen, sonst
  liefe jede Anfrage in eine DB-Runde. Löschen/Ändern verwirft den Cache sofort.
- `lastUsedAt` wird höchstens einmal pro Minute geschrieben; ein UPDATE pro
  Aufruf wäre für eine Anzeige, die auf die Minute genau reicht, verschwendet.
