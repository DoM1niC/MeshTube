import { localeOf, tr, type MsgParams } from './i18n.js';

/**
 * Fehler mit HTTP-Status, Code und Meldung. Die Meldung ist der deutsche Text
 * (zugleich Übersetzungsschlüssel, siehe lib/i18n.ts), Werte als {name} +
 * params. `message` trägt die deutsche Fassung (Logs); ausgeliefert wird in der
 * Sprache der Anfrage.
 */
export class ApiError extends Error {
  /** Meldung mit {platzhaltern} — Schlüssel für die Übersetzung */
  readonly template: string;

  constructor(
    public statusCode: number,
    public code: string,
    message: string,
    public params?: MsgParams,
  ) {
    super(tr(message, 'de', params));
    this.template = message;
    this.name = 'ApiError';
  }
}

/** Fehlerantwort ohne throw (Hooks, die selbst antworten) — in der Sprache der Anfrage. */
export function errorBody(
  req: Parameters<typeof localeOf>[0],
  code: string,
  message: string,
  params?: MsgParams,
): { error: { code: string; message: string } } {
  return { error: { code, message: tr(message, localeOf(req), params) } };
}
