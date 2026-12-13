import { Queue, Worker } from 'bullmq';
import fp from 'fastify-plugin';
import { Redis } from 'ioredis';
import { env, isTest } from '../env.js';
import { bullPrefix } from '../lib/redisKeys.js';
import { syncAllOidcUsers } from '../services/oidc.js';
import { getSettings, onSettingsChanged } from '../services/settings.js';
import {
  deliverNow,
  refreshAllRemoteVideos,
  setDeliveryEnqueuer,
  type DeliveryJob,
} from '../services/federation.js';
import {
  processPendingMastodonImports,
  requeueStaleChannelImports,
} from '../services/channelImports.js';
import { syncDueChannels } from '../services/channelSync.js';
import { pruneOrphanedPlaylistItems } from '../services/playlists.js';
import { reconcileLiveStreams } from '../services/liveStreams.js';
import { notifyPendingPublishedVideos } from '../services/notifications.js';
import { cleanupAbandonedUploads, requeueStaleJobs } from '../services/transcodeJobs.js';
import { trackQueue, untrackQueues } from '../services/metrics.js';

const OIDC_SYNC_QUEUE = 'oidc-sync';
const MAINTENANCE_QUEUE = 'maintenance';
const AP_DELIVERY_QUEUE = 'ap-delivery';

declare module 'fastify' {
  interface FastifyInstance {
    queues: { oidcSync: Queue } | null;
  }
}

export default fp(
  async (app) => {
    if (isTest) {
      app.decorate('queues', null);
      return;
    }

    const connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
    connection.on('error', (err) => app.log.warn({ err: err.message }, 'BullMQ-Redis-Fehler'));

    const oidcSyncQueue = new Queue(OIDC_SYNC_QUEUE, { connection, prefix: bullPrefix });

    // Wartungs-Queue: Watchdog reiht Transcode-Jobs verwaister Runner neu ein
    const maintenanceQueue = new Queue(MAINTENANCE_QUEUE, { connection, prefix: bullPrefix });
    const maintenanceWorker = new Worker(
      MAINTENANCE_QUEUE,
      async (job) => {
        // Live-Reconcile (15 s): MediaMTX-Zustände mit der DB abgleichen — Backstop
        // für den Fall, dass runOnReady/NotReady-Hooks fehlen (z. B. Scratch-Image).
        if (job.name === 'live') {
          await reconcileLiveStreams(app.log).catch((err) =>
            app.log.warn({ err }, 'Live-Reconcile fehlgeschlagen'),
          );
          return;
        }
        // Föderation (30 min): bestehende/neue Videos gefolgter Remote-Kanäle
        // per Outbox-Pull nachladen (Push erreicht nicht-öffentliche Instanzen nicht)
        if (job.name === 'federation') {
          await refreshAllRemoteVideos(app.log).catch((err) =>
            app.log.warn({ err }, 'Remote-Video-Refresh fehlgeschlagen'),
          );
          // verwaiste Playlist-/Später-Ansehen-Einträge (gelöschte Videos) entsorgen
          await pruneOrphanedPlaylistItems().catch((err) =>
            app.log.warn({ err }, 'Playlist-Waisen-GC fehlgeschlagen'),
          );
          return;
        }
        // Aufbewahrung (stündlich): Tabellen, die sonst unbegrenzt wachsen —
        // abgelaufene Sitzungen/API-Token, alte Impressionen, gelesene
        // Benachrichtigungen, unbenutzte föderierte Videos (services/retention.ts)
        if (job.name === 'retention') {
          const { runRetention } = await import('../services/retention.js');
          const removed = await runRetention(app.log);
          app.log.info({ removed }, 'Aufbewahrung gelaufen');
          // Vorschaubilder für ältere Videos nachrüsten (je ein kleiner Schub)
          const { continueStoryboardBackfill } = await import('../services/storyboards.js');
          await continueStoryboardBackfill().catch((err) =>
            app.log.warn({ err }, 'Nachrüsten der Vorschaubilder fehlgeschlagen'),
          );
          // … und fehlende Auto-Untertitel (sieht hier auch nach, wenn schon alles erledigt schien)
          const { continueCaptionBackfill } = await import('../services/captionBackfill.js');
          await continueCaptionBackfill({ recheck: true }).catch((err) =>
            app.log.warn({ err }, 'Nachrüsten der Untertitel fehlgeschlagen'),
          );
          return;
        }
        // Kanal-Sync (5 min): fällige Kanäle ziehen neue Videos ihrer Quelle nach
        if (job.name === 'channel-sync') {
          await syncDueChannels(app.log).catch((err) =>
            app.log.warn({ err }, 'Kanal-Sync-Tick fehlgeschlagen'),
          );
          return;
        }
        await requeueStaleJobs(app.log).catch((err) =>
          app.log.warn({ err }, 'Transcode-Job-Watchdog fehlgeschlagen'),
        );
        await requeueStaleChannelImports(app.log).catch((err) =>
          app.log.warn({ err }, 'Kanal-Import-Watchdog fehlgeschlagen'),
        );
        await cleanupAbandonedUploads(app.log);
        // abgelaufene Passwort-Reset-/Verifikations-Tokens entsorgen
        const { cleanupExpiredAuthTokens } = await import('../services/authTokens.js');
        await cleanupExpiredAuthTokens().catch(() => {});
        // abgelaufene Fernseher-Anmeldungen („Mit dem Smartphone anmelden")
        const { cleanupExpiredDeviceLogins } = await import('../services/deviceLogins.js');
        await cleanupExpiredDeviceLogins().catch(() => {});
        // Fernseher-Kopplung: abgelaufene Codes, lange verwaiste Fernseher
        const { cleanupCast } = await import('../services/cast.js');
        await cleanupCast().catch(() => {});
        // Watch Parties: beendete und verwaiste nach einem Tag löschen
        const { cleanupWatchParties } = await import('../services/watchParties.js');
        await cleanupWatchParties().catch(() => {});
        // geplante Veröffentlichungen: fällige Videos an Abonnenten melden
        await notifyPendingPublishedVideos().catch((err) =>
          app.log.warn({ err }, 'Benachrichtigungs-Sweep fehlgeschlagen'),
        );
        // Backstop für serverseitige Mastodon-Kanal-Importe (kein Runner beteiligt)
        await processPendingMastodonImports().catch((err) =>
          app.log.warn({ err }, 'Mastodon-Import-Sweep fehlgeschlagen'),
        );
      },
      { connection, prefix: bullPrefix },
    );
    await maintenanceQueue
      .upsertJobScheduler('transcode-watchdog', { every: 60_000 }, { name: 'watchdog' })
      .catch((err) => app.log.warn({ err }, 'Watchdog-Scheduling fehlgeschlagen'));
    await maintenanceQueue
      .upsertJobScheduler('live-reconcile', { every: 15_000 }, { name: 'live' })
      .catch((err) => app.log.warn({ err }, 'Live-Reconcile-Scheduling fehlgeschlagen'));
    await maintenanceQueue
      .upsertJobScheduler('federation-refresh', { every: 30 * 60_000 }, { name: 'federation' })
      .catch((err) => app.log.warn({ err }, 'Federation-Refresh-Scheduling fehlgeschlagen'));
    await maintenanceQueue
      .upsertJobScheduler('channel-sync', { every: 5 * 60_000 }, { name: 'channel-sync' })
      .catch((err) => app.log.warn({ err }, 'Kanal-Sync-Scheduling fehlgeschlagen'));
    await maintenanceQueue
      .upsertJobScheduler('retention', { every: 60 * 60_000 }, { name: 'retention' })
      .catch((err) => app.log.warn({ err }, 'Aufbewahrungs-Scheduling fehlgeschlagen'));
    // Beim Start einmalig auffrischen — fängt Abos ein, die vor diesem Feature
    // (oder während der Server aus war) angelegt wurden.
    void refreshAllRemoteVideos(app.log).catch((err) =>
      app.log.warn({ err }, 'Initialer Remote-Video-Refresh fehlgeschlagen'),
    );
    // Fällige Kanal-Syncs beim Start einmalig anstoßen (Ausfallzeit aufholen).
    void syncDueChannels(app.log).catch((err) =>
      app.log.warn({ err }, 'Initialer Kanal-Sync fehlgeschlagen'),
    );
    // Vorschaubilder für ältere Videos nachrüsten (danach hält completeJob es am Laufen)
    void import('../services/storyboards.js')
      .then((m) => m.continueStoryboardBackfill())
      .catch((err) => app.log.warn({ err }, 'Nachrüsten der Vorschaubilder fehlgeschlagen'));
    void import('../services/captionBackfill.js')
      .then((m) => m.continueCaptionBackfill())
      .catch((err) => app.log.warn({ err }, 'Nachrüsten der Untertitel fehlgeschlagen'));
    // Die Schlange der Sprecherwechsel lebt nur im Arbeitsspeicher — nach einem Neustart neu füllen
    void import('../services/captionSpeakers.js')
      .then((m) => m.queueMissingSpeakerSplits())
      .catch((err) => app.log.warn({ err }, 'Sprecherwechsel konnten nicht eingereiht werden'));

    // ActivityPub-Zustellung mit Retries/Backoff (tote Instanzen blockieren nichts)
    const apDeliveryQueue = new Queue(AP_DELIVERY_QUEUE, {
      connection,
      prefix: bullPrefix,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: true,
        removeOnFail: 100,
      },
    });
    const apDeliveryWorker = new Worker(
      AP_DELIVERY_QUEUE,
      async (job) => {
        await deliverNow(job.data as DeliveryJob, app.log);
      },
      { connection, prefix: bullPrefix, concurrency: 4 },
    );
    // Ohne diesen Listener endet eine endgültig gescheiterte Zustellung
    // spurlos: deliverNow loggt zwar den einzelnen Versuch, aber nichts sagt,
    // dass ein Like/Kommentar am Ende NIE ankam.
    apDeliveryWorker.on('failed', (job, err) =>
      app.log.warn(
        {
          err,
          jobId: job?.id,
          inbox: (job?.data as DeliveryJob | undefined)?.inboxUrl,
          type: (job?.data as DeliveryJob | undefined)?.activity?.type,
          attempts: job?.attemptsMade,
        },
        'AP-Zustellung endgültig gescheitert',
      ),
    );
    setDeliveryEnqueuer(async (job) => {
      await apDeliveryQueue.add('deliver', job);
    });
    const worker = new Worker(
      OIDC_SYNC_QUEUE,
      async () => {
        await syncAllOidcUsers(app.log);
      },
      { connection, prefix: bullPrefix },
    );
    worker.on('failed', (job, err) =>
      app.log.warn({ err, jobId: job?.id }, 'OIDC-Sync-Job fehlgeschlagen'),
    );

    // Wiederkehrenden Sync-Job passend zu den Einstellungen (de)aktivieren
    async function reschedule() {
      const settings = await getSettings();
      if (settings.authOidcEnabled) {
        await oidcSyncQueue.upsertJobScheduler(
          'oidc-sync-schedule',
          { every: settings.oidcSyncIntervalMinutes * 60_000 },
          { name: 'sync' },
        );
        app.log.info(
          { intervalMinutes: settings.oidcSyncIntervalMinutes },
          'OIDC-Sync-Intervall aktiv',
        );
      } else {
        await oidcSyncQueue.removeJobScheduler('oidc-sync-schedule').catch(() => {});
      }
    }

    reschedule().catch((err) => app.log.warn({ err }, 'OIDC-Sync-Scheduling fehlgeschlagen'));
    onSettingsChanged(() => {
      reschedule().catch((err) => app.log.warn({ err }, 'OIDC-Sync-Rescheduling fehlgeschlagen'));
    });

    app.decorate('queues', { oidcSync: oidcSyncQueue });
    // Füllstand für /metrics (meshtube_queue_jobs)
    trackQueue(OIDC_SYNC_QUEUE, oidcSyncQueue);
    trackQueue(MAINTENANCE_QUEUE, maintenanceQueue);
    trackQueue(AP_DELIVERY_QUEUE, apDeliveryQueue);

    app.addHook('onClose', async () => {
      setDeliveryEnqueuer(null);
      untrackQueues();
      await worker.close();
      await maintenanceWorker.close();
      await apDeliveryWorker.close();
      await oidcSyncQueue.close();
      await maintenanceQueue.close();
      await apDeliveryQueue.close();
      await connection.quit().catch(() => connection.disconnect());
    });
  },
  { name: 'queue' },
);
