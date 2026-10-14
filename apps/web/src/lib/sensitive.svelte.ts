// Sensible Inhalte (NSFW): effektive Anzeige-Richtlinie des angemeldeten
// Nutzers (bzw. Instanz-Standard für Gäste) — global verfügbar, damit
// Videokarten ohne Prop-Threading wissen, ob sie verschwimmen müssen.
// +layout.svelte füllt den Kontext bei jeder Datenänderung.
import type { SensitivePolicy, SensitivePrefs, SensitiveType } from '@meshtube/shared';
import type { MessageKey } from '#lib/i18n/index.svelte.ts';

export type { SensitivePolicy, SensitivePrefs, SensitiveType };

const ctx = $state({
  prefs: null as SensitivePrefs | null,
  instanceDefault: 'blur' as SensitivePolicy,
});

export function setSensitiveContext(
  prefs: SensitivePrefs | null,
  instanceDefault: SensitivePolicy | undefined,
): void {
  ctx.prefs = prefs;
  ctx.instanceDefault = instanceDefault ?? 'blur';
}

/** Effektive Richtlinie für eine Kategorie: Kategorie-Override → global → Instanz. */
export function effectivePolicy(type: SensitiveType): SensitivePolicy {
  const categoryOverride =
    type === 'violent' ? ctx.prefs?.violent : type === 'sexual' ? ctx.prefs?.sexual : null;
  return categoryOverride ?? ctx.prefs?.default ?? ctx.instanceDefault;
}

/**
 * Darstellung eines (ggf.) sensiblen Videos in Listen/Karten:
 * 'normal' = unauffällig, 'blur' = Vorschau verschwommen + Badge,
 * 'warn' = Badge ohne Blur. („hide" filtert der Server — taucht ein Video
 * trotzdem auf, z. B. per Direktlink-Karte, behandeln wir es wie blur.)
 */
export function cardView(type: SensitiveType | null | undefined): 'normal' | 'blur' | 'warn' {
  if (type == null) return 'normal';
  const policy = effectivePolicy(type);
  if (policy === 'show') return 'normal';
  if (policy === 'warn') return 'warn';
  return 'blur';
}

/** Muss vor der Wiedergabe ein Warnschirm bestätigt werden? */
export function needsConfirmation(type: SensitiveType | null | undefined): boolean {
  return type != null && effectivePolicy(type) !== 'show';
}

export const SENSITIVE_TYPE_LABELS: Record<SensitiveType, MessageKey> = {
  other: 'sensitive.typeOther',
  violent: 'sensitive.typeViolent',
  sexual: 'sensitive.typeSexual',
};

export const SENSITIVE_POLICY_LABELS: Record<SensitivePolicy, MessageKey> = {
  hide: 'sensitive.policyHide',
  blur: 'sensitive.policyBlur',
  warn: 'sensitive.policyWarn',
  show: 'sensitive.policyShow',
};
