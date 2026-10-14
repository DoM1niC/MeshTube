import { apiFetch } from '#lib/api.ts';
import type { PartyPreview } from '@meshtube/shared';
import type { PageLoad } from './$types';

// Einladung zur Watch Party: Gastgeber, aktuelles Video (nur wenn der
// Betrachter es sehen darf) und wer gerade dabei ist. Beitreten geht nur
// angemeldet — Gäste bekommen die Anmeldung mit Rückweg hierher.
export const load: PageLoad = async ({ fetch, params, parent }) => {
  const { user } = await parent();
  const code = params.code;
  if (!user) return { code, preview: null, problem: 'login' as const };
  const res = await apiFetch(`/api/v1/parties/code/${encodeURIComponent(code)}`, undefined, fetch);
  if (!res.ok) return { code, preview: null, problem: 'invalid' as const };
  const { party } = (await res.json()) as { party: PartyPreview };
  return { code, preview: party, problem: null };
};
