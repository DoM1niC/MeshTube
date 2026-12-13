// Schmaler Client für einen OpenAI-kompatiblen KI-Server (Chat). Bewusst ohne
// SDK: gebraucht werden zwei Endpunkte, und `fetch` blockiert den Haupt-Thread
// nicht (anders als alles, was über libsql läuft).
import { ApiError } from './errors.js';

export interface AiTarget {
  /** Basis-Adresse mit /v1, ohne Schrägstrich am Ende */
  url: string;
  apiKey: string;
  model: string;
}

export interface AiMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** `https://host` → `https://host/v1`; ein angegebener Pfad bleibt, wie er ist. */
export function aiBaseUrl(raw: string): string {
  const url = new URL(raw.trim());
  if (url.pathname === '/' || url.pathname === '') url.pathname = '/v1';
  return url.toString().replace(/\/+$/, '');
}

function authHeaders(target: Pick<AiTarget, 'apiKey'>): Record<string, string> {
  return target.apiKey ? { authorization: `Bearer ${target.apiKey}` } : {};
}

/** Fehlertext des Servers (`{ error: { message } }`) bzw. der Statuscode. */
async function failureReason(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const body = JSON.parse(text) as { error?: { message?: unknown } | string };
    const message = typeof body.error === 'string' ? body.error : body.error?.message;
    if (typeof message === 'string' && message)
      return `HTTP ${res.status}: ${message.slice(0, 200)}`;
  } catch {
    // kein JSON — der Statuscode muss reichen
  }
  return `HTTP ${res.status}`;
}

function unavailable(reason: string): ApiError {
  return new ApiError(502, 'AI_UNAVAILABLE', 'Der KI-Server antwortet nicht: {reason}', { reason });
}

async function aiFetch(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    throw unavailable(
      name === 'TimeoutError' ? 'Timeout' : err instanceof Error ? err.message : 'network',
    );
  }
}

/** Modelle des Servers (`GET /models`). */
export async function aiListModels(target: Omit<AiTarget, 'model'>): Promise<string[]> {
  const res = await aiFetch(`${target.url}/models`, { headers: authHeaders(target) }, 15_000);
  if (!res.ok) throw unavailable(await failureReason(res));
  const body = (await res.json().catch(() => null)) as { data?: { id?: unknown }[] } | null;
  return (body?.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === 'string');
}

/**
 * Eine Antwort des Sprachmodells als Text. Nachdenken ist abgeschaltet
 * (`reasoning_effort: none`) — Vorschläge und Übersetzungen brauchen es nicht,
 * und es kostet ein Vielfaches an Zeit. Server, die den Parameter nicht kennen,
 * bekommen dieselbe Anfrage noch einmal ohne ihn.
 */
export async function aiChat(
  target: AiTarget,
  messages: AiMessage[],
  opts: { maxTokens: number; temperature?: number; timeoutMs?: number },
): Promise<string> {
  const base = {
    model: target.model,
    messages,
    max_tokens: opts.maxTokens,
    temperature: opts.temperature ?? 0.3,
    stream: false,
  };
  const send = (body: object) =>
    aiFetch(
      `${target.url}/chat/completions`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...authHeaders(target) },
        body: JSON.stringify(body),
      },
      opts.timeoutMs ?? 120_000,
    );
  let res = await send({ ...base, reasoning_effort: 'none' });
  if (res.status === 400) res = await send(base);
  if (!res.ok) throw unavailable(await failureReason(res));
  const body = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: unknown } }[];
  } | null;
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.trim() === '') {
    throw unavailable('empty response');
  }
  // Modelle, die ihren Gedankengang in die Antwort schreiben
  return content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

/** Das erste JSON-Objekt aus einer Modellantwort (auch in ```-Zäunen oder mit Vorrede). */
export function extractJsonObject(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}
