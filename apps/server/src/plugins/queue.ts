import { Queue, Worker } from 'bullmq';
import fp from 'fastify-plugin';
import { Redis } from 'ioredis';
import { env, isTest } from '../env.js';
import { syncAllOidcUsers } from '../services/oidc.js';
import { getSettings, onSettingsChanged } from '../services/settings.js';
import { deliverNow, setDeliveryEnqueuer, type DeliveryJob } from '../services/federation.js';
import { reconcileLiveStreams } from '../services/liveStreams.js';
import { notifyPendingPublishedVideos } from '../services/notifications.js';
import { cleanupAbandonedUploads, requeueStaleJobs } from '../services/transcodeJobs.js';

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

    const oidcSyncQueue = new Queue(OIDC_SYNC_QUEUE, { connection });

    // Wartungs-Queue: Watchdog reiht Transcode-Jobs verwaister Runner neu ein
    const maintenanceQueue = new Queue(MAINTENANCE_QUEUE, { connection });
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
        await requeueStaleJobs(app.log);
        await cleanupAbandonedUploads(app.log);
        // geplante Veröffentlichungen: fällige Videos an Abonnenten melden
        await notifyPendingPublishedVideos().catch((err) =>
          app.log.warn({ err }, 'Benachrichtigungs-Sweep fehlgeschlagen'),
        );
      },
      { connection },
    );
    await maintenanceQueue
      .upsertJobScheduler('transcode-watchdog', { every: 60_000 }, { name: 'watchdog' })
      .catch((err) => app.log.warn({ err }, 'Watchdog-Scheduling fehlgeschlagen'));
    await maintenanceQueue
      .upsertJobScheduler('live-reconcile', { every: 15_000 }, { name: 'live' })
      .catch((err) => app.log.warn({ err }, 'Live-Reconcile-Scheduling fehlgeschlagen'));

    // ActivityPub-Zustellung mit Retries/Backoff (tote Instanzen blockieren nichts)
    const apDeliveryQueue = new Queue(AP_DELIVERY_QUEUE, {
      connection,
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
      { connection, concurrency: 4 },
    );
    setDeliveryEnqueuer(async (job) => {
      await apDeliveryQueue.add('deliver', job);
    });
    const worker = new Worker(
      OIDC_SYNC_QUEUE,
      async () => {
        await syncAllOidcUsers(app.log);
      },
      { connection },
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

    app.addHook('onClose', async () => {
      setDeliveryEnqueuer(null);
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
