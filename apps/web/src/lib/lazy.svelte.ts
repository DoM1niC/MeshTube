// Selten gebrauchte, global eingehängte Bausteine (Dialoge, Menüs, TV/Party)
// gehören nicht ins Start-Bundle: Jede Seite lud sonst ~25 kB gzip mit, die
// ein normaler Besuch nie ausführt.
//
// Einbinden: `{#if x.component}<x.component … />{/if}` DIREKT in dem Block, der
// das Ein-/Ausblenden steuert — ein `{#await}` dazwischen verschluckte das
// Ausblenden (Übergänge sind in Svelte 5 lokal zu ihrem Block).

import type { Component } from 'svelte';

type Loaded<T> = { readonly component: T | null; ensure: () => Promise<void> };

/**
 * `idle`: im Leerlauf vorab laden (Menüs — der erste Klick soll nicht warten).
 * Sonst erst mit `ensure()`, beim ersten Gebrauch.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Props beliebiger Komponenten
export function lazyComponent<T extends Component<any>>(
  load: () => Promise<{ default: T }>,
  opts: { idle?: boolean } = {},
): Loaded<T> {
  const state = $state<{ component: T | null }>({ component: null });
  let pending: Promise<void> | null = null;
  const ensure = () =>
    (pending ??= load().then(
      (module) => {
        state.component = module.default;
      },
      () => {
        pending = null; // Netz weg: beim nächsten Gebrauch erneut versuchen
      },
    ));
  if (opts.idle && typeof window !== 'undefined') whenIdle(() => void ensure());
  return {
    get component() {
      return state.component;
    },
    ensure,
  };
}

function whenIdle(run: () => void): void {
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 4000 });
  else setTimeout(run, 1500); // Safari kennt requestIdleCallback nicht
}
