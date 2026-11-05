import { and, eq } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { db } from '../db/index.js';
import { runners, transcodeJobs } from '../db/schema.js';
import { randomToken, sha256hex } from '../lib/crypto.js';

export type DbRunner = typeof runners.$inferSelect;

// Runner gilt als online, wenn der letzte Heartbeat < 60 s her ist
export const RUNNER_ONLINE_MS = 60_000;

export async function createRunner(name: string): Promise<{ runner: DbRunner; token: string }> {
  // Token wird nur einmal im Klartext zurückgegeben — DB speichert den Hash
  const token = `mtr_${randomToken()}`;
  const runner: typeof runners.$inferInsert = {
    id: uuidv7(),
    name: name.trim(),
    tokenHash: sha256hex(token),
    createdAt: Date.now(),
  };
  await db.insert(runners).values(runner);
  return {
    runner: (await db.select().from(runners).where(eq(runners.id, runner.id)).get())!,
    token,
  };
}

export async function findRunnerByToken(token: string): Promise<DbRunner | undefined> {
  return db
    .select()
    .from(runners)
    .where(eq(runners.tokenHash, sha256hex(token)))
    .get();
}

export async function touchRunner(id: string): Promise<void> {
  await db.update(runners).set({ lastSeenAt: Date.now() }).where(eq(runners.id, id));
}

export async function deleteRunner(id: string): Promise<void> {
  await db.delete(runners).where(eq(runners.id, id));
}

// Runner (de)aktivieren. Deaktiviert = bekommt keine neuen Jobs mehr; ein
// laufender Job wird noch fertig gestellt. Gibt den Runner zurück bzw.
// undefined, wenn es ihn nicht (mehr) gibt.
export async function setRunnerEnabled(
  id: string,
  enabled: boolean,
): Promise<DbRunner | undefined> {
  const runner = await db.select().from(runners).where(eq(runners.id, id)).get();
  if (!runner) return undefined;
  await db
    .update(runners)
    .set({ disabledAt: enabled ? null : Date.now() })
    .where(eq(runners.id, id));
  return db.select().from(runners).where(eq(runners.id, id)).get();
}

export async function listRunners(): Promise<
  Array<{
    id: string;
    name: string;
    online: boolean;
    disabled: boolean;
    lastSeenAt: number | null;
    currentJob: { id: string; videoId: string; progress: number } | null;
    createdAt: number;
  }>
> {
  const rows = await db.select().from(runners).all();
  const result = [];
  for (const runner of rows) {
    const activeJob = await db
      .select({
        id: transcodeJobs.id,
        videoId: transcodeJobs.videoId,
        progress: transcodeJobs.progress,
      })
      .from(transcodeJobs)
      .where(and(eq(transcodeJobs.runnerId, runner.id), eq(transcodeJobs.status, 'processing')))
      .get();
    result.push({
      id: runner.id,
      name: runner.name,
      online: runner.lastSeenAt !== null && Date.now() - runner.lastSeenAt < RUNNER_ONLINE_MS,
      disabled: runner.disabledAt !== null,
      lastSeenAt: runner.lastSeenAt,
      currentJob: activeJob
        ? { id: activeJob.id, videoId: activeJob.videoId, progress: activeJob.progress }
        : null,
      createdAt: runner.createdAt,
    });
  }
  return result;
}
