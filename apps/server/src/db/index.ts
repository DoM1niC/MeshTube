import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { env } from '../env.js';
import * as schema from './schema.js';

if (env.DATABASE_URL.startsWith('file:')) {
  mkdirSync(path.dirname(env.DATABASE_URL.slice('file:'.length)), { recursive: true });
}

// ── SQLite-Anbindung ─────────────────────────────────────────────────────
//
// libsql arbeitet SYNCHRON auf dem Haupt-Thread: Solange eine Anweisung läuft,
// steht der ganze Server. Daraus folgen drei Einstellungen:
//
// 1. WAL + synchronous=NORMAL (prepareDatabase). Im Standard-Rollback-Journal
//    kostete jeder Schreibzugriff (Aufrufzähler, Verlauf, Feed-Impressionen)
//    mehrere fsyncs — gemessen 2,7 ms, Spitzen über 30 ms, statt 0,04 ms. WAL
//    steht in der Datei; synchronous gilt dagegen je VERBINDUNG, und libsql
//    hält einen Pool (jedes Promise.all mit Abfragen öffnet eine weitere).
//    Deshalb wird der Pool beim Start einmal vollständig geöffnet und jede
//    Verbindung eingestellt. Unter WAL ist NORMAL sicher vor Beschädigung;
//    nach einem Stromausfall fehlen höchstens die letzten Transaktionen.
//    Litestream (docs/backup.md) empfiehlt genau diese Einstellung.
// 2. Busy-Timeout: Litestream sperrt beim Checkpoint kurz. Ohne Timeout (der
//    libsql-Standard ist 0) scheiterte ein Schreibzugriff genau dann sofort
//    mit SQLITE_BUSY.
// 3. Transaktions-Sperre im Prozess: Eine Transaktion (BEGIN IMMEDIATE) hält
//    die Schreibsperre über mehrere awaits. Die Mikrotasks verschiedener
//    Anfragen verschränken sich — schrieb eine andere Anfrage in dieser Zeit,
//    scheiterte sie sofort; mit Busy-Timeout stünde sogar der ganze Server,
//    weil die Transaktion ohne die (blockierte) Ereignisschleife nie fertig
//    wird. Deshalb warten alle Anweisungen außerhalb einer offenen Transaktion
//    asynchron, bis sie abgeschlossen ist — es gibt immer nur eine.

/** Verbindungen im Pool — mehr bringen nichts, SQLite schreibt ohnehin nur eine. */
const POOL_SIZE = 8;
/** Wartezeit auf eine fremde Sperre (Litestream, sqlite3-CLI), in ms. */
const BUSY_TIMEOUT_MS = 5000;

const rawClient = createClient({
  url: env.DATABASE_URL,
  concurrency: POOL_SIZE,
  timeout: BUSY_TIMEOUT_MS,
});

/** Läuft gerade eine Transaktion? (Promise erfüllt sich an ihrem Ende) */
let openTransaction: Promise<void> | null = null;
/** Markiert den async-Kontext der laufenden Transaktion. */
const transactionContext = new AsyncLocalStorage<true>();

/** Methoden, die außerhalb einer Transaktion auf deren Ende warten. */
const GATED = new Set<string | symbol>(['execute', 'batch', 'executeMultiple', 'migrate']);

/**
 * Ausgeführte Anweisungen seit Start (ohne die innerhalb von Transaktionen).
 * Für den Wächter-Test, dass Listen nicht je Eintrag abfragen
 * (tests/listQueries.test.ts) — jede Anweisung hält hier den ganzen Server an.
 */
export const statementCount = { value: 0 };

export const client: Client = new Proxy(rawClient, {
  get(target, prop) {
    const value: unknown = Reflect.get(target, prop, target);
    if (typeof value !== 'function') return value;
    const method = value as (...args: unknown[]) => unknown;
    if (!GATED.has(prop)) return method.bind(target);
    return async (...args: unknown[]) => {
      // Anweisungen AUS der Transaktion (globales db statt tx) warten nicht
      // auf sich selbst. Die Prüfung steht direkt vor dem Aufruf — libsql
      // führt die Anweisung eine Mikrotask später aus, eine danach begonnene
      // Transaktion braucht bis zu ihrem BEGIN mehrere: sie kommt nicht dazwischen.
      while (openTransaction && !transactionContext.getStore()) await openTransaction;
      statementCount.value++;
      return method.apply(target, args);
    };
  },
});

export const db = drizzle(client, { schema });

const baseTransaction = db.transaction.bind(db);
db.transaction = (async (...args: Parameters<typeof baseTransaction>) => {
  // Verschachtelt (sollte über tx.transaction laufen) — nicht auf sich selbst warten
  if (transactionContext.getStore()) return baseTransaction(...args);
  while (openTransaction) await openTransaction;
  let finished!: () => void;
  openTransaction = new Promise<void>((resolve) => (finished = resolve));
  try {
    return await transactionContext.run(true, () => baseTransaction(...args));
  } finally {
    openTransaction = null;
    finished();
  }
}) as typeof db.transaction;

/**
 * Beim Start (vor den Migrationen): WAL einschalten und jede Verbindung des
 * Pools auf synchronous=NORMAL stellen. Scheitert WAL (In-Memory-Datenbank,
 * Dateisystem ohne Shared Memory), bleibt alles beim sicheren Standard.
 */
export async function prepareDatabase(): Promise<void> {
  if (!env.DATABASE_URL.startsWith('file:')) return;
  let mode = '';
  try {
    const result = await rawClient.execute('PRAGMA journal_mode=WAL');
    mode = String(result.rows[0]?.journal_mode ?? '').toLowerCase();
  } catch (err) {
    console.warn('SQLite: WAL ließ sich nicht einschalten —', (err as Error).message);
  }
  if (mode !== 'wal') return;
  // Alle Verbindungen auf einmal anfordern: Der Pool öffnet dafür jede, die
  // er haben darf — danach entstehen keine neuen mehr (sie werden wiederverwendet)
  await Promise.all(
    Array.from({ length: POOL_SIZE }, () => rawClient.execute('PRAGMA synchronous=NORMAL')),
  );
}

/**
 * Beim Herunterfahren: den WAL in die Hauptdatei zurückschreiben, dann alle
 * Verbindungen schließen. libsql tut das beim Schließen NICHT von selbst —
 * ohne Checkpoint fehlte einer Kopie nur von meshtube.db alles seit dem
 * letzten automatischen Checkpoint (docs/backup.md).
 */
export async function closeDatabase(): Promise<void> {
  try {
    await client.execute('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    // kein WAL (In-Memory) oder gerade gesperrt — Schließen geht trotzdem
  }
  client.close();
}
