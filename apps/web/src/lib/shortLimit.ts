// Grenze der automatischen Shorts-Einstufung als Text („3 Minuten", „90 Sekunden").
// Die Instanz meldet sie über /instance/config (Admin-Einstellung shortMaxSeconds);
// ältere Instanzen tun das nicht — dann gilt der Server-Standard.
import { t } from '#lib/i18n/index.svelte.ts';

/** Server-Standard von shortMaxSeconds (services/settings.ts) */
const DEFAULT_SHORT_MAX_SECONDS = 180;

export function shortLimitText(seconds: number | null | undefined): string {
  const limit = seconds ?? DEFAULT_SHORT_MAX_SECONDS;
  if (limit % 60 !== 0) return t('studio.limitSeconds', { n: limit });
  return limit === 60 ? t('studio.limitOneMinute') : t('studio.limitMinutes', { n: limit / 60 });
}
