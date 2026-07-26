import { page } from '$app/state';
import type { InstanceConfig } from '@meshtube/shared';

/**
 * Name der Instanz, wie ihn der Admin unter Einstellungen → Instanz gesetzt hat
 * (`GET /api/v1/instance/config`, im Layout geladen). Überall statt einer
 * hartkodierten Marke verwenden: Header, Seitentitel, Meta-Tags.
 *
 * Fallback nur, solange die Konfiguration noch nicht geladen ist (App ohne
 * gewählte Instanz, API nicht erreichbar) — leere Namen zählen als „nicht
 * gesetzt", sonst stünde eine leere Lücke im Header.
 */
export function instanceName(): string {
  const config = page.data.config as InstanceConfig | null | undefined;
  return config?.instanceName?.trim() || 'MeshTube';
}

/** `"<Seite> — <Instanz>"` für `<title>`; ohne Argument nur der Instanzname. */
export function pageTitle(prefix?: string | null): string {
  const name = instanceName();
  return prefix ? `${prefix} — ${name}` : name;
}
