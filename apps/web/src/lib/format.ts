export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '';
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`;
}

const rtf = new Intl.RelativeTimeFormat('de', { numeric: 'auto' });

export function formatRelativeTime(timestamp: number): string {
  const diffSeconds = Math.round((timestamp - Date.now()) / 1000);
  const abs = Math.abs(diffSeconds);
  if (abs < 60) return 'gerade eben';
  if (abs < 3600) return rtf.format(Math.trunc(diffSeconds / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.trunc(diffSeconds / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.trunc(diffSeconds / 86400), 'day');
  if (abs < 86400 * 365) return rtf.format(Math.trunc(diffSeconds / (86400 * 30)), 'month');
  return rtf.format(Math.trunc(diffSeconds / (86400 * 365)), 'year');
}

const compactNumber = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });

export function formatViews(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0';
  if (n < 1000) return String(Math.trunc(n));
  if (n < 1_000_000) return `${compactNumber.format(n / 1000)} k`;
  return `${compactNumber.format(n / 1_000_000)} M`;
}

// Exaktes Datum + Uhrzeit für Hover-Tooltips (deutsches Format)
export function formatExactDateTime(timestamp: number): string {
  return (
    new Date(timestamp).toLocaleString('de-DE', {
      weekday: 'short',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }) + ' Uhr'
  );
}

export function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('de-DE', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}
