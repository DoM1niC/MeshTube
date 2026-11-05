import path from 'node:path';
import { z } from 'zod';

// Repo-Root, damit relative Pfade unabhängig vom Aufruf-Verzeichnis funktionieren
// (gilt für den tsx-Betrieb; ein späterer dist-Build braucht eine eigene Lösung).
export const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..');

for (const envPath of [path.join(repoRoot, '.env'), path.resolve('.env')]) {
  try {
    process.loadEnvFile(envPath);
    break;
  } catch {
    // keine .env an dieser Stelle — weiter probieren bzw. echte Umgebung nutzen
  }
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  // Browser-sichtbare Basis-URL (im Dev der Vite-Server, der /api proxied) —
  // daraus wird u. a. die OIDC redirect_uri gebaut.
  PUBLIC_BASE_URL: z.url().default('http://localhost:5173'),
  DATABASE_URL: z.string().default('file:./data/meshtube.db'),
  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
  // Namensraum für ALLES, was diese Instanz in Valkey ablegt: BullMQ-Queues,
  // Zähl-/Ticket-Schlüssel und Pub/Sub-Kanäle. Pflicht, sobald sich mehrere
  // Anwendungen eine Valkey teilen — BullMQ adressiert Jobs allein über
  // `<prefix>:<queue>`, ein zweiter Dienst mit derselben Queue klaut sonst die
  // Jobs (sein Worker verwirft sie mangels passendem Payload, und der eigene
  // Worker sieht sie nie).
  REDIS_PREFIX: z
    .string()
    .regex(/^[A-Za-z0-9_.-]+$/, 'nur Buchstaben, Ziffern, . _ -')
    .default('meshtube'),
  MEDIA_DIR: z.string().default('./data/media'),
  // Optionale separate Domain für Medien/HLS/Downloads (z. B. https://media.example.org).
  // Leer = same-origin über /media (wie bisher). Ohne abschließenden Slash.
  MEDIA_BASE_URL: z.string().default(''),
  // Schlüssel für Cookie-Signierung und Verschlüsselung gespeicherter Secrets
  APP_SECRET: z.string().min(16).default('dev-secret-unsicher-nur-fuer-dev!'),
  // Bearer für GET /metrics (Prometheus). Leer = kein Metrik-Endpunkt.
  METRICS_TOKEN: z
    .string()
    .optional()
    .transform((v) => v || undefined)
    .refine((v) => v === undefined || v.length >= 16, 'mindestens 16 Zeichen'),
  // Android App Links (Digital Asset Links): Package-Name der App und die
  // SHA-256-Signatur-Fingerprints, die /.well-known/assetlinks.json ausliefert.
  // Default = MeshTube-Release-Key (apk_key.jks) + Debug-Key, damit geteilte
  // https-Links direkt in der App öffnen. Mehrere Fingerprints kommagetrennt.
  // Muss der applicationId der nativen App entsprechen (nicht einem davon
  // abweichenden Kotlin-Namespace im Quellcode!) — sonst schlägt die
  // App-Link-Verifikation fehl und https-Links öffnen im Browser statt in der App.
  ANDROID_APP_PACKAGE: z.string().default('eu.threedns.meshtube'),
  ANDROID_APP_FINGERPRINTS: z
    .string()
    .default(
      'A7:C3:F7:F8:D6:C1:0D:F6:20:A9:FC:6D:84:8B:53:5A:2F:25:B5:C8:05:81:30:0F:6E:42:F4:2C:85:5D:61:B3,' +
        'B7:FC:9D:CA:B6:84:E3:27:BE:8F:62:38:20:9C:E6:E5:1A:A5:E9:79:C8:68:65:FD:2F:07:17:89:F3:0F:63:AB',
    ),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Ungültige Umgebungsvariablen:\n' + z.prettifyError(parsed.error));
  process.exit(1);
}

function resolveFileUrl(url: string): string {
  if (!url.startsWith('file:')) return url;
  const filePath = url.slice('file:'.length);
  return 'file:' + (path.isAbsolute(filePath) ? filePath : path.join(repoRoot, filePath));
}

export const env = {
  ...parsed.data,
  DATABASE_URL: resolveFileUrl(parsed.data.DATABASE_URL),
  MEDIA_DIR: path.isAbsolute(parsed.data.MEDIA_DIR)
    ? parsed.data.MEDIA_DIR
    : path.join(repoRoot, parsed.data.MEDIA_DIR),
};

export const isDev = env.NODE_ENV === 'development';
export const isTest = env.NODE_ENV === 'test';

// Produktions-Guards: verhindern, dass eine Prod-Instanz still mit Dev-Defaults
// bootet (kaputte OIDC-redirect_uri / ActivityPub-Actor-URLs, unsicheres Secret).
if (env.NODE_ENV === 'production') {
  const fatal: string[] = [];
  if (env.APP_SECRET === 'dev-secret-unsicher-nur-fuer-dev!') {
    fatal.push('APP_SECRET muss gesetzt werden (min. 16 Zeichen, zufällig).');
  }
  if (env.PUBLIC_BASE_URL === 'http://localhost:5173') {
    fatal.push(
      'PUBLIC_BASE_URL zeigt noch auf den Dev-Default — OIDC & ActivityPub brechen damit.',
    );
  }
  if (fatal.length > 0) {
    console.error('Produktions-Konfiguration unvollständig:\n- ' + fatal.join('\n- '));
    process.exit(1);
  }
  if (!env.PUBLIC_BASE_URL.startsWith('https://')) {
    console.warn('WARN: PUBLIC_BASE_URL ist nicht https:// — in Produktion dringend empfohlen.');
  }
}
