// Globaler Theme-State: Dark ist Default, Light wird über die Klasse `light` auf <html>
// aktiviert (siehe html.light-Overrides in app.css). Ein Inline-Script in app.html setzt
// die Klasse vor dem ersten Paint, damit es beim Laden nicht flackert.

import { applyNativeTheme } from '#lib/native.ts';

export const theme = $state({ current: 'dark' as 'dark' | 'light' });

/** Initialisiert den State aus der <html>-Klasse (die das Inline-Script gesetzt hat). */
export function initTheme(): void {
  theme.current = document.documentElement.classList.contains('light') ? 'light' : 'dark';
  // Native Leisten (App) an das aktuelle Theme angleichen
  applyNativeTheme(theme.current === 'dark');
}

/** Wechselt zwischen Dark und Light und merkt sich die Wahl in localStorage. */
export function toggleTheme(): void {
  theme.current = theme.current === 'dark' ? 'light' : 'dark';
  const isLight = theme.current === 'light';
  document.documentElement.classList.toggle('light', isLight);
  document.documentElement.classList.toggle('dark', !isLight);
  applyNativeTheme(!isLight);
  try {
    localStorage.setItem('mt_theme', theme.current);
  } catch {
    /* localStorage nicht verfügbar → Wahl gilt nur für diese Sitzung */
  }
}
