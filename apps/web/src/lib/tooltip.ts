// Svelte-Action für Theme-Tooltips: use:tooltip={'Text'}
// Styling in app.css (.mt-tooltip) — folgt Dark/Light automatisch.
// Global existiert immer nur EIN Tooltip (Singleton) — Scroll, Klick und
// Navigation räumen ihn zwangsweise ab, damit nichts hängen bleibt.

let activeTip: HTMLDivElement | null = null;
let listenersInstalled = false;

// Tooltips sind ein Hover-Feature. Auf Touch-Geräten (Handy/Tablet ohne Maus)
// gibt es kein mouseleave, und ein Tap löst `focus` aus → der Tooltip bliebe
// hängen. Dort deshalb gar nicht anzeigen.
function isHoverPointer(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(hover: hover)').matches === true;
}

function destroyActiveTip(): void {
  activeTip?.remove();
  activeTip = null;
}

function installGlobalListeners(): void {
  if (listenersInstalled || typeof window === 'undefined') return;
  listenersInstalled = true;
  window.addEventListener('scroll', destroyActiveTip, { capture: true, passive: true });
  window.addEventListener('pointerdown', destroyActiveTip, { capture: true });
  window.addEventListener('pagehide', destroyActiveTip);
}

export function tooltip(node: HTMLElement, text: string) {
  let current = text;
  let showTimer: ReturnType<typeof setTimeout> | null = null;
  let ownTip: HTMLDivElement | null = null;
  installGlobalListeners();

  function show() {
    if (!current || !isHoverPointer()) return;
    if (showTimer) clearTimeout(showTimer);
    showTimer = setTimeout(() => {
      // vorherigen Tooltip (auch von anderen Elementen) immer entfernen
      destroyActiveTip();
      if (!node.isConnected) return;

      const el = document.createElement('div');
      el.className = 'mt-tooltip';
      el.textContent = current;
      document.body.appendChild(el);
      activeTip = el;
      ownTip = el;

      const rect = node.getBoundingClientRect();
      const tip = el.getBoundingClientRect();
      let left = rect.left + rect.width / 2 - tip.width / 2;
      left = Math.max(8, Math.min(left, window.innerWidth - tip.width - 8));
      // bevorzugt oberhalb, sonst unterhalb
      let top = rect.top - tip.height - 8;
      if (top < 8) top = rect.bottom + 8;
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
      requestAnimationFrame(() => el.classList.add('mt-tooltip-visible'));
    }, 250);
  }

  function hide() {
    if (showTimer) {
      clearTimeout(showTimer);
      showTimer = null;
    }
    if (ownTip) {
      ownTip.remove();
      if (activeTip === ownTip) activeTip = null;
      ownTip = null;
    }
  }

  node.addEventListener('mouseenter', show);
  node.addEventListener('mouseleave', hide);
  node.addEventListener('focus', show);
  node.addEventListener('blur', hide);

  return {
    update(newText: string) {
      current = newText;
      if (ownTip) ownTip.textContent = newText;
    },
    destroy() {
      hide();
      node.removeEventListener('mouseenter', show);
      node.removeEventListener('mouseleave', hide);
      node.removeEventListener('focus', show);
      node.removeEventListener('blur', hide);
    },
  };
}
