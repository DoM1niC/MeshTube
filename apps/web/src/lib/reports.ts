import type { ReportReason } from '@meshtube/shared';
import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';

// Übersetzungs-Keys der Meldegründe (Dialog + Admin-Ansicht)
const reportReasonKeys: Record<ReportReason, MessageKey> = {
  spam: 'report.reasonSpam',
  sexual: 'report.reasonSexual',
  violence: 'report.reasonViolence',
  hate: 'report.reasonHate',
  harmful: 'report.reasonHarmful',
  'child-safety': 'report.reasonChildSafety',
  copyright: 'report.reasonCopyright',
  misinformation: 'report.reasonMisinformation',
  other: 'report.reasonOther',
};

/** Beschriftung eines Meldegrunds in der aktuellen Sprache. */
export function reportReasonLabel(reason: ReportReason): string {
  return t(reportReasonKeys[reason]);
}

// Reihenfolge im Melden-Dialog
export const reportReasonOrder: ReportReason[] = [
  'spam',
  'misinformation',
  'sexual',
  'violence',
  'hate',
  'harmful',
  'child-safety',
  'copyright',
  'other',
];
