// Anzeigename einer Video-Kategorie in der Oberflächensprache.
//
// Die Standardkategorien legt Migration 0022 mit deutschen Namen an. Solange
// ein Eintrag noch Slug UND Namen von dort trägt, zeigt die Oberfläche die
// Übersetzung; hat der Admin ihn umbenannt, gilt sein Name — die Kategorien
// gehören der Instanz. Bewusst im Client: Serverseitig übersetzte Listen
// müssten jeden Cache nach Sprache trennen.
import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';

const DEFAULTS: Record<string, { name: string; key: MessageKey }> = {
  musik: { name: 'Musik', key: 'category.musik' },
  gaming: { name: 'Gaming', key: 'category.gaming' },
  'film-und-animation': { name: 'Film & Animation', key: 'category.filmAnimation' },
  bildung: { name: 'Bildung', key: 'category.bildung' },
  'wissenschaft-und-technik': { name: 'Wissenschaft & Technik', key: 'category.scienceTech' },
  'nachrichten-und-politik': { name: 'Nachrichten & Politik', key: 'category.newsPolitics' },
  sport: { name: 'Sport', key: 'category.sport' },
  unterhaltung: { name: 'Unterhaltung', key: 'category.unterhaltung' },
  vlogs: { name: 'Vlogs & Menschen', key: 'category.vlogs' },
  kochen: { name: 'Kochen & Genuss', key: 'category.kochen' },
  reisen: { name: 'Reisen & Events', key: 'category.reisen' },
  comedy: { name: 'Comedy', key: 'category.comedy' },
};

export function categoryName(category: { slug: string; name: string }): string {
  const known = DEFAULTS[category.slug];
  return known && known.name === category.name ? t(known.key) : category.name;
}
