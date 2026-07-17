// Svelte-Action für Theme-Tooltips: use:tooltip={'Text'}
// Styling in app.css (.mt-tooltip) — folgt Dark/Light automatisch.
export function tooltip(node: HTMLElement, text: string) {
  let current = text;
  let el: HTMLDivElement | null = null;
  let showTimer: ReturnType<typeof setTimeout> | null = null;

  function show() {
    if (!current || el) return;
    showTimer = setTimeout(() => {
      el = document.createElement('div');
      el.className = 'mt-tooltip';
      el.textContent = current;
      document.body.appendChild(el);

      const rect = node.getBoundingClientRect();
      const tip = el.getBoundingClientRect();
      let left = rect.left + rect.width / 2 - tip.width / 2;
      left = Math.max(8, Math.min(left, window.innerWidth - tip.width - 8));
      // bevorzugt oberhalb, sonst unterhalb
      let top = rect.top - tip.height - 8;
      if (top < 8) top = rect.bottom + 8;
      el.style.left = `${left}px`;
      el.style.top = `${top}px`;
      requestAnimationFrame(() => el?.classList.add('mt-tooltip-visible'));
    }, 250);
  }

  function hide() {
    if (showTimer) {
      clearTimeout(showTimer);
      showTimer = null;
    }
    el?.remove();
    el = null;
  }

  node.addEventListener('mouseenter', show);
  node.addEventListener('mouseleave', hide);
  node.addEventListener('focus', show);
  node.addEventListener('blur', hide);

  return {
    update(newText: string) {
      current = newText;
      if (el) el.textContent = newText;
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
