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

// Fernseher-Oberfläche (Fokus-Navigation per Fernbedienung, 10-Fuß-Design) —
// ebenfalls VOR dem ersten Paint, sonst spränge das Layout sichtbar um. Die
// Android-App hängt auf Fernsehern „MeshTubeTV" an den User-Agent (TvSupport.kt);
// `mt_tv` ist die Wahl aus den Einstellungen ('1' an, '0' aus, fehlt = automatisch).
// Dieselbe Regel steht in #lib/tv.svelte.ts (tvPreferred) — beide gleich halten.
try {
  var tvChoice = null;
  try {
    tvChoice = localStorage.getItem('mt_tv');
  } catch {
    /* localStorage nicht verfügbar → automatisch */
  }
  if (tvChoice === '1' || (tvChoice !== '0' && /MeshTubeTV/.test(navigator.userAgent))) {
    document.documentElement.classList.add('tv');
  }
} catch {
  /* nie am Rendern hindern */
}
