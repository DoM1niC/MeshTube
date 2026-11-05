import { runnerStoryboardSchema, type RunnerStoryboard } from '@meshtube/shared';

/**
 * Gespeicherter Bildstreifen (Spalte videos.storyboard: JSON bzw. 'none') –
 * null bei fehlend, 'none' (versucht, keiner möglich) oder kaputtem Inhalt.
 */
export function parseStoredStoryboard(value: string | null): RunnerStoryboard | null {
  if (!value || value === 'none') return null;
  try {
    const parsed = runnerStoryboardSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
