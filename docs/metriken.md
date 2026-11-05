# Metriken (Prometheus)

Der API-Server liefert unter `GET /metrics` Betriebswerte im Prometheus-Textformat.
Der Endpunkt existiert nur, wenn `METRICS_TOKEN` gesetzt ist (mindestens 16 Zeichen,
z. B. `openssl rand -hex 24`), und verlangt ihn als Bearer. Er hängt am **API-Port**
(Standard 3000), nicht hinter dem Web-Proxy: Prometheus fragt im internen Netz direkt
ab, von außen bleibt `/metrics` eine 404 der Web-App.

```yaml
# prometheus.yml
scrape_configs:
  - job_name: meshtube
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/meshtube-token
    static_configs:
      - targets: ['meshtube-api:3000']
```

## Was drinsteht

| Metrik                                                 | Art        | Bedeutung                                                                                                                                                   |
| ------------------------------------------------------ | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `meshtube_http_requests_total{method,route,status}`    | Zähler     | Anfragen je Routen-**Vorlage** (`/api/v1/videos/:id`) — nie die echte URL, sonst wüchse die Zahl der Zeitreihen mit jeder ID. `unmatched` = 404 ohne Route. |
| `meshtube_http_request_duration_seconds{method,route}` | Histogramm | Antwortzeit; `/media/*` enthält das Senden der Datei.                                                                                                       |
| `meshtube_websocket_connections{kind}`                 | Momentwert | Offene WebSockets dieser Instanz: `chat`, `cast`, `party`.                                                                                                  |
| `meshtube_queue_jobs{queue,state}`                     | Momentwert | BullMQ: `ap-delivery`, `maintenance`, `oidc-sync` × `active`/`waiting`/`delayed`/`failed`.                                                                  |
| `meshtube_runner_jobs{type,status}`                    | Momentwert | Offene Runner-Jobs (`pending`/`processing`) je Art (`transcode`, `import`, `edit`, `caption`).                                                              |
| `meshtube_runners{state}`                              | Momentwert | `online` (Herzschlag < 60 s), `offline`, `disabled`.                                                                                                        |
| `meshtube_live_streams`                                | Momentwert | Gerade laufende Livestreams.                                                                                                                                |
| `meshtube_users`, `meshtube_videos{status}`            | Momentwert | Bestand, höchstens 5 Minuten alt.                                                                                                                           |
| `meshtube_db_statements_total`                         | Zähler     | Ausgeführte DB-Anweisungen (gleicher Zähler wie `tests/listQueries.test.ts`).                                                                               |
| `meshtube_up`                                          | Momentwert | `0` = die Datenbank war für die Metriken nicht erreichbar (die Antwort kommt trotzdem).                                                                     |
| `process_*`, `nodejs_*`                                | gemischt   | CPU, RSS, Heap, aktive Ressourcen, Node-Version — Namen wie bei prom-client, fertige Node.js-Dashboards passen.                                             |
| `nodejs_eventloop_lag_{mean,p50,p99,max}_seconds`      | Momentwert | Verteilung **seit dem letzten Abruf** (danach zurückgesetzt).                                                                                               |

## Worauf achten

- **Event-Loop-Verzögerung** ist der wichtigste Wert: libsql arbeitet synchron auf dem
  Haupt-Thread, jede lange Anweisung hält den ganzen Server an. `p99` dauerhaft über
  50 ms oder `max` über 1 s deutet auf eine Abfrage, die mit dem Bestand wächst.
- Da die Event-Loop-Werte je Abruf zurückgesetzt werden, sollte nur **ein**
  Prometheus die Instanz abfragen (zwei teilen sich sonst die Messung).
- Mehrere API-Instanzen: Alle `meshtube_http_*`, `nodejs_*` und
  `meshtube_websocket_connections` gelten je Instanz, die DB-Werte sind für alle gleich.

Umsetzung: `services/metrics.ts` (Sammeln), `lib/prometheus.ts` (Textformat, bewusst ohne
prom-client — abgekündigt, und es zöge `@opentelemetry/api` in SvelteKit und tus mit
hinein), `plugins/metrics.ts` (Zählung), `routes/metrics.ts` (Endpunkt).
