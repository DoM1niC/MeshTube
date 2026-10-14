import { loadManageTexts } from '#lib/i18n/index.svelte.ts';
import type { PageLoad } from './$types';

// Texte der Verwaltungsseiten (#lib/i18n) — erst nach dem Root-Layout, das im
// Browser die Sprache festlegt
export const load: PageLoad = async ({ parent }) => {
  await parent();
  await loadManageTexts();
};
