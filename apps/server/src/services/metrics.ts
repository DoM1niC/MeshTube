// Betriebsmetriken für Prometheus (`GET /metrics`, routes/metrics.ts).
//
// Drei Quellen:
// - Laufend gezählt (HTTP-Anfragen, WebSocket-Verbindungen) — plugins/metrics.ts.
// - Prozesswerte (CPU, Speicher, Event-Loop-Verzögerung) — Namen wie bei
//   prom-client, damit fertige Node.js-Dashboards passen.
// - Momentwerte aus DB und Valkey beim Abruf. libsql arbeitet SYNCHRON auf dem
//   Haupt-Thread (db/index.ts): Nur kleine Abfragen über Indizes, der Bestand
//   (Konten, Videos) höchstens alle 5 Minuten.

import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { Queue } from 'bullmq';
import { count, eq, inArray } from 'drizzle-orm';
import { db, statementCount } from '../db/index.js';
import { liveStreams, runners, transcodeJobs, users, videos } from '../db/schema.js';
import {
  Counter,
  Histogram,
  counterFamily,
  gauge,
  renderFamilies,
  type MetricFamily,
  type Sample,
} from '../lib/prometheus.js';
import { RUNNER_ONLINE_MS } from './runners.js';

export const httpRequests = new Counter(
  'meshtube_http_requests_total',
  'HTTP-Anfragen nach Methode, Route (Vorlage) und Status.',
  ['method', 'route', 'status'],
);

export const httpDuration = new Histogram(
  'meshtube_http_request_duration_seconds',
  'Antwortzeit der HTTP-Anfragen nach Methode und Route.',
  ['method', 'route'],
  [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
);

export type SocketKind = 'chat' | 'cast' | 'party' | 'other';

/** Offene WebSockets dieser Instanz je Art. */
const sockets = new Map<SocketKind, number>();

export function socketOpened(kind: SocketKind): void {
  sockets.set(kind, (sockets.get(kind) ?? 0) + 1);
}

export function socketClosed(kind: SocketKind): void {
  sockets.set(kind, Math.max(0, (sockets.get(kind) ?? 0) - 1));
}

/** Art eines WebSockets an seinem Pfad. */
export function socketKindOf(url: string | undefined): SocketKind {
  const path = (url ?? '').split('?')[0] ?? '';
  if (path.startsWith('/api/v1/chat/')) return 'chat';
  if (path.startsWith('/api/v1/cast/')) return 'cast';
  if (path.startsWith('/api/v1/parties/')) return 'party';
  return 'other';
}

const queues = new Map<string, Queue>();

/** BullMQ-Queue für `meshtube_queue_jobs` anmelden (plugins/queue.ts). */
export function trackQueue(name: string, queue: Queue): void {
  queues.set(name, queue);
}

export function untrackQueues(): void {
  queues.clear();
}

// Event-Loop: Verteilung seit dem letzten Abruf (danach zurückgesetzt) — genau
// das zeigt, ob eine lange DB-Anweisung den Server angehalten hat.
const loopDelay = monitorEventLoopDelay({ resolution: 10 });
loopDelay.enable();

const startedAt = Date.now() - Math.round(process.uptime() * 1000);

function processFamilies(): MetricFamily[] {
  const cpu = process.cpuUsage();
  const mem = process.memoryUsage();
  const ns = (v: number) => (Number.isFinite(v) ? v / 1e9 : 0);
  const families: MetricFamily[] = [
    counterFamily('process_cpu_user_seconds_total', 'CPU-Zeit im Nutzermodus.', [
      { value: cpu.user / 1e6 },
    ]),
    counterFamily('process_cpu_system_seconds_total', 'CPU-Zeit im Kernel.', [
      { value: cpu.system / 1e6 },
    ]),
    gauge('process_resident_memory_bytes', 'Belegter Arbeitsspeicher (RSS).', [{ value: mem.rss }]),
    gauge('process_start_time_seconds', 'Startzeit des Prozesses (Unix-Sekunden).', [
      { value: Math.floor(startedAt / 1000) },
    ]),
    gauge('nodejs_heap_size_total_bytes', 'Größe des V8-Heaps.', [{ value: mem.heapTotal }]),
    gauge('nodejs_heap_size_used_bytes', 'Belegter V8-Heap.', [{ value: mem.heapUsed }]),
    gauge('nodejs_external_memory_bytes', 'Speicher außerhalb des Heaps (Buffer, native).', [
      { value: mem.external },
    ]),
    gauge(
      'nodejs_eventloop_lag_mean_seconds',
      'Event-Loop-Verzögerung, Mittel seit dem letzten Abruf.',
      [{ value: ns(loopDelay.mean) }],
    ),
    gauge('nodejs_eventloop_lag_p50_seconds', 'Event-Loop-Verzögerung, Median.', [
      { value: ns(loopDelay.percentile(50)) },
    ]),
    gauge('nodejs_eventloop_lag_p99_seconds', 'Event-Loop-Verzögerung, 99. Perzentil.', [
      { value: ns(loopDelay.percentile(99)) },
    ]),
    gauge('nodejs_eventloop_lag_max_seconds', 'Event-Loop-Verzögerung, längster Halt.', [
      { value: ns(loopDelay.max) },
    ]),
    gauge('nodejs_active_resources', 'Aktive Ressourcen der Event-Loop (Sockets, Timer, …).', [
      { value: process.getActiveResourcesInfo().length },
    ]),
    gauge('nodejs_version_info', 'Node.js-Version.', [
      { labels: { version: process.version }, value: 1 },
    ]),
  ];
  loopDelay.reset();
  return families;
}

const JOB_STATES = ['active', 'waiting', 'delayed', 'failed'] as const;

async function queueFamily(): Promise<MetricFamily> {
  const samples: Sample[] = [];
  await Promise.all(
    [...queues].map(async ([name, queue]) => {
      try {
        const counts = await queue.getJobCounts(...JOB_STATES);
        for (const state of JOB_STATES) {
          samples.push({ labels: { queue: name, state }, value: counts[state] ?? 0 });
        }
      } catch {
        // Valkey weg: die Queue fehlt in diesem Abruf (meshtube_up zeigt den Rest)
      }
    }),
  );
  return gauge('meshtube_queue_jobs', 'Jobs der BullMQ-Queues nach Zustand.', samples);
}

async function workFamilies(): Promise<MetricFamily[]> {
  // Nur offene Jobs: die Tabelle behält alle erledigten (Index status + created_at)
  const jobs = await db
    .select({ type: transcodeJobs.type, status: transcodeJobs.status, n: count() })
    .from(transcodeJobs)
    .where(inArray(transcodeJobs.status, ['pending', 'processing']))
    .groupBy(transcodeJobs.type, transcodeJobs.status);
  const runnerRows = await db
    .select({ lastSeenAt: runners.lastSeenAt, disabledAt: runners.disabledAt })
    .from(runners);
  const now = Date.now();
  const runnerStates = { online: 0, offline: 0, disabled: 0 };
  for (const r of runnerRows) {
    const online = r.lastSeenAt !== null && now - r.lastSeenAt < RUNNER_ONLINE_MS;
    if (r.disabledAt !== null) runnerStates.disabled++;
    else if (online) runnerStates.online++;
    else runnerStates.offline++;
  }
  const live = await db
    .select({ n: count() })
    .from(liveStreams)
    .where(eq(liveStreams.status, 'live'))
    .get();
  return [
    gauge(
      'meshtube_runner_jobs',
      'Offene Runner-Jobs (Transcode, Import, Schnitt, Untertitel) nach Zustand.',
      jobs.map((j) => ({ labels: { type: j.type, status: j.status }, value: j.n })),
    ),
    gauge(
      'meshtube_runners',
      'Registrierte Runner: online (Herzschlag < 60 s), offline, deaktiviert.',
      Object.entries(runnerStates).map(([state, value]) => ({ labels: { state }, value })),
    ),
    gauge('meshtube_live_streams', 'Gerade laufende Livestreams.', [{ value: live?.n ?? 0 }]),
  ];
}

const INVENTORY_TTL_MS = 5 * 60_000;
let inventory: { at: number; families: MetricFamily[] } | null = null;

async function inventoryFamilies(): Promise<MetricFamily[]> {
  if (inventory && Date.now() - inventory.at < INVENTORY_TTL_MS) return inventory.families;
  const userCount = await db.select({ n: count() }).from(users).get();
  const byStatus = await db
    .select({ status: videos.status, n: count() })
    .from(videos)
    .groupBy(videos.status);
  const families = [
    gauge('meshtube_users', 'Konten dieser Instanz (höchstens 5 min alt).', [
      { value: userCount?.n ?? 0 },
    ]),
    gauge(
      'meshtube_videos',
      'Lokale Videos nach Status (höchstens 5 min alt).',
      byStatus.map((r) => ({ labels: { status: r.status }, value: r.n })),
    ),
  ];
  inventory = { at: Date.now(), families };
  return families;
}

/** Alle Metriken im Textformat. Fällt die DB aus, steht `meshtube_up 0` drin statt eines 500. */
export async function renderMetrics(): Promise<string> {
  const families: MetricFamily[] = [...processFamilies()];
  let up = 1;
  try {
    families.push(...(await workFamilies()), ...(await inventoryFamilies()));
  } catch {
    up = 0;
  }
  families.push(await queueFamily());
  families.push(
    gauge(
      'meshtube_websocket_connections',
      'Offene WebSockets dieser Instanz (Livechat, Cast, Watch Party).',
      [...sockets].map(([kind, value]) => ({ labels: { kind }, value })),
    ),
    counterFamily('meshtube_db_statements_total', 'Ausgeführte DB-Anweisungen seit dem Start.', [
      { value: statementCount.value },
    ]),
    httpRequests.family(),
    httpDuration.family(),
    gauge('meshtube_up', '1 = Datenbank für die Metriken erreichbar.', [{ value: up }]),
  );
  return renderFamilies(families);
}
