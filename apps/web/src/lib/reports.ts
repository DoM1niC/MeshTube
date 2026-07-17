import type { ReportReason } from '@meshtube/shared';

// Deutsche Beschriftungen der Meldegründe (Dialog + Admin-Ansicht).
export const reportReasonLabels: Record<ReportReason, string> = {
  spam: 'Spam oder Irreführung',
  sexual: 'Sexuelle Inhalte',
  violence: 'Gewalt oder abstoßende Inhalte',
  hate: 'Hass oder Belästigung',
  harmful: 'Schädliche oder gefährliche Handlungen',
  'child-safety': 'Gefährdung von Minderjährigen',
  copyright: 'Urheberrechtsverletzung',
  misinformation: 'Falschinformation',
  other: 'Sonstiges',
};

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
