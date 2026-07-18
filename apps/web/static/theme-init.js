// Gespeichertes Theme vor dem ersten Paint anwenden (kein Flash) — Dark bleibt Default.
// Bewusst als externe Datei (nicht inline in app.html): SvelteKit gibt eigenen
// Inline-Scripts in app.html KEINE CSP-Nonce, wodurch ein Inline-Script in Produktion
// (script-src 'self' 'nonce-…') blockiert würde. Selbst-gehostete Scripts sind erlaubt.
try {
  if (localStorage.getItem('mt_theme') === 'light') {
    document.documentElement.classList.remove('dark');
    document.documentElement.classList.add('light');
  }
} catch {
  /* localStorage nicht verfügbar → Dark-Default */
}
