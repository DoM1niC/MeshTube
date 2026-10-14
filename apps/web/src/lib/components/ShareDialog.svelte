<script lang="ts">
  import { fade, scale } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import { formatDuration } from '#lib/format.ts';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import { closeShareDialog, shareState, toast } from '#lib/ui.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';
  import { nativeOpenExternal } from '#lib/native.ts';
  import QrCode from '#lib/components/QrCode.svelte';
  import { tv } from '#lib/tv.svelte.ts';

  // „Anfangen bei"-Schalter + editierbare Zeit (nur bei Videos mit Zeitstempel)
  let withTime = $state(false);
  let timeStr = $state(formatDuration(shareState.startAtSeconds ?? 0));
  let urlInput = $state<HTMLInputElement | undefined>();

  // „m:ss" / „h:mm:ss" / „ss" → Sekunden (NaN bei Unsinn)
  function parseTime(input: string): number {
    const parts = input.trim().split(':');
    if (parts.length === 0 || parts.length > 3) return NaN;
    let total = 0;
    for (const part of parts) {
      const n = parseInt(part, 10);
      if (Number.isNaN(n) || n < 0 || String(n).length === 0) return NaN;
      total = total * 60 + n;
    }
    return total;
  }

  // Effektive URL inkl. optionalem ?t=<sekunden>
  const shareUrl = $derived.by(() => {
    if (!withTime || shareState.startAtSeconds == null) return shareState.url;
    const parsed = parseTime(timeStr);
    const secs = Number.isFinite(parsed) && parsed >= 0 ? parsed : shareState.startAtSeconds;
    try {
      const u = new URL(shareState.url);
      u.searchParams.set('t', String(Math.floor(secs)));
      return u.toString();
    } catch {
      return shareState.url;
    }
  });

  const title = $derived(shareState.title || instanceName());

  // Einbetten: Video-URLs (/watch/:id) → /embed/:id, Livestreams
  // (/live/@handle) → /embed/live/@handle im iframe. `embeddable: false` vom
  // Aufrufer (geschützter Stream) unterdrückt den Code ganz.
  let showEmbed = $state(false);
  // Live-Embeds: Autostart abschaltbar (?autoplay=0) — jede automatische
  // Verbindung ist eine Zuschauer-Session, auch wenn niemand hinsieht.
  let embedAutoplay = $state(true);
  const embedTarget = $derived.by((): { url: string; live: boolean } | null => {
    if (shareState.embeddable === false) return null;
    try {
      const u = new URL(shareState.url);
      const watch = u.pathname.match(/^\/watch\/([^/]+)$/);
      if (watch) return { url: `${u.origin}/embed/${watch[1]}`, live: false };
      const live = u.pathname.match(/^\/live\/(@[^/]+)$/);
      if (live) return { url: `${u.origin}/embed/live/${live[1]}`, live: true };
      return null;
    } catch {
      return null;
    }
  });
  const embedUrl = $derived(
    embedTarget
      ? embedTarget.live && !embedAutoplay
        ? `${embedTarget.url}?autoplay=0`
        : embedTarget.url
      : null,
  );
  const embedCode = $derived(
    embedUrl
      ? `<iframe width="560" height="315" src="${embedUrl}" frameborder="0" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen></iframe>`
      : '',
  );

  // Inline-Feedback am Kopieren-Button: Label wechselt kurz auf „✓ Kopiert!"
  // (grün, mit Pop-Animation) und wieder zurück — statt/zusätzlich zum Toast.
  let linkCopied = $state(false);
  let embedCopied = $state(false);
  let linkTimer: ReturnType<typeof setTimeout> | undefined;
  let embedTimer: ReturnType<typeof setTimeout> | undefined;

  async function copyEmbed(): Promise<void> {
    try {
      await navigator.clipboard.writeText(embedCode);
      embedCopied = true;
      clearTimeout(embedTimer);
      embedTimer = setTimeout(() => (embedCopied = false), 1600);
    } catch {
      toast(t('share.copyManually'), 'info');
    }
  }

  type Target = {
    key: string;
    /** Markenname (unübersetzt) — ODER labelKey für übersetzbare Ziele */
    label?: string;
    labelKey?: MessageKey;
    bg: string;
    href: () => string;
  };

  // ── Fediverse (Mastodon & Co.) ───────────────────────────────────────
  // Es gibt nicht DIE Mastodon-URL — geteilt wird über die share-Seite der
  // eigenen Instanz. Die Domain wird einmal abgefragt und gemerkt.
  const FEDI_STORAGE = 'mt_fediverse_instance';
  function loadFediInstance(): string {
    try {
      return localStorage.getItem(FEDI_STORAGE) ?? '';
    } catch {
      return '';
    }
  }
  let showFediverse = $state(false);
  let fediInstance = $state(loadFediInstance());
  let fediInput = $state<HTMLInputElement | undefined>();

  function shareToFediverse(): void {
    // Nutzer tippen gern die volle URL oder ihr Handle — Domain herausschälen
    const domain = fediInstance
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/^@?[^@/]*@/, '')
      .replace(/[/?#].*$/, '');
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) {
      toast(t('share.fediverseInvalid'), 'error');
      fediInput?.focus();
      return;
    }
    fediInstance = domain;
    try {
      localStorage.setItem(FEDI_STORAGE, domain);
    } catch {
      /* localStorage nicht verfügbar */
    }
    const href = `https://${domain}/share?text=${encodeURIComponent(`${title} ${shareUrl}`)}`;
    if (nativeOpenExternal(href)) return;
    window.open(href, '_blank', 'noopener,noreferrer');
  }

  const targets: Target[] = [
    {
      key: 'fediverse',
      label: 'Fediverse',
      bg: 'bg-[#6364FF]',
      href: () => '',
    },
    {
      key: 'whatsapp',
      label: 'WhatsApp',
      bg: 'bg-[#25D366]',
      href: () => `https://wa.me/?text=${encodeURIComponent(`${title} ${shareUrl}`)}`,
    },
    {
      key: 'telegram',
      label: 'Telegram',
      bg: 'bg-[#26A5E4]',
      href: () =>
        `https://t.me/share/url?url=${encodeURIComponent(shareUrl)}&text=${encodeURIComponent(title)}`,
    },
    {
      key: 'x',
      label: 'X',
      bg: 'bg-black',
      href: () =>
        `https://twitter.com/intent/tweet?url=${encodeURIComponent(shareUrl)}&text=${encodeURIComponent(title)}`,
    },
    {
      key: 'facebook',
      label: 'Facebook',
      bg: 'bg-[#1877F2]',
      href: () => `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`,
    },
    {
      key: 'reddit',
      label: 'Reddit',
      bg: 'bg-[#FF4500]',
      href: () =>
        `https://www.reddit.com/submit?url=${encodeURIComponent(shareUrl)}&title=${encodeURIComponent(title)}`,
    },
    {
      key: 'email',
      labelKey: 'share.email',
      bg: 'bg-zinc-600',
      href: () =>
        `mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(shareUrl)}`,
    },
  ];

  function openTarget(target: Target): void {
    if (target.key === 'fediverse') {
      // Instanz bekannt → direkt teilen; sonst Eingabezeile aufklappen
      if (fediInstance && !showFediverse) {
        shareToFediverse();
        return;
      }
      showFediverse = !showFediverse;
      if (showFediverse) setTimeout(() => fediInput?.focus(), 50);
      return;
    }
    const href = target.href();
    if (target.key === 'email') {
      window.location.href = href; // mailto: → Capacitor reicht es als Intent weiter
      return;
    }
    // In der App raus aus der WebView: `window.open` öffnet dort kein Fenster,
    // das Share-Ziel liefe ins Leere. Im Web bleibt es beim neuen Tab.
    if (nativeOpenExternal(href)) return;
    window.open(href, '_blank', 'noopener,noreferrer');
  }

  async function copyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(shareUrl);
      linkCopied = true;
      clearTimeout(linkTimer);
      linkTimer = setTimeout(() => (linkCopied = false), 1600);
    } catch {
      // Fallback: Feld markieren
      urlInput?.select();
      toast(t('share.copyManually'), 'info');
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') closeShareDialog();
  }
</script>

<svelte:window onkeydown={onKeydown} />

<!-- Backdrop -->
<div
  transition:fade={{ duration: 150 }}
  class="fixed inset-0 z-[75] flex items-end justify-center bg-black/70 p-0 sm:items-center sm:p-4"
>
  <!-- Klick auf den Hintergrund schließt -->
  <button
    type="button"
    class="absolute inset-0 cursor-default"
    aria-label={t('share.closeDialog')}
    onclick={closeShareDialog}
  ></button>

  <div
    role="dialog"
    aria-modal="true"
    aria-label={t('share.title')}
    transition:scale={{ duration: 180, start: 0.96, easing: quintOut }}
    class="border-line bg-surface-2 relative w-full max-w-lg rounded-t-2xl border p-5 shadow-2xl sm:rounded-2xl sm:p-6"
  >
    <div class="mb-5 flex items-center justify-between">
      <h3 class="text-lg font-bold">{t('share.title')}</h3>
      <button
        type="button"
        onclick={closeShareDialog}
        class="hover:bg-surface-3 -mr-1 rounded-full p-1.5 text-zinc-400 hover:text-zinc-100"
        aria-label={t('common.close')}
      >
        <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </div>

    <!-- Fernseher: Weiterteilen passiert am Handy — QR-Code statt Social-Zielen
         (die öffneten Browser-Fenster, die es auf dem Fernseher nicht gibt) -->
    {#if tv.active}
      <div class="mb-5 flex items-center gap-5">
        <QrCode value={shareUrl} label={t('share.scanQr')} class="h-36 w-36 shrink-0 rounded-lg" />
        <p class="text-sm text-zinc-300">{t('share.scanQr')}</p>
      </div>
    {/if}

    <!-- Social-Ziele -->
    <div class="mb-5 flex flex-wrap gap-4" data-tv-hide>
      {#each targets as target (target.key)}
        <button
          type="button"
          onclick={() => openTarget(target)}
          class="flex w-16 flex-col items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-100"
        >
          <span
            class="flex h-12 w-12 items-center justify-center rounded-full text-white {target.bg}"
          >
            {#if target.key === 'fediverse'}
              <!-- Mastodon-Elefant (steht stellvertretend fürs Fediverse) -->
              <svg class="h-6 w-6" viewBox="0 0 24 24" fill="currentColor">
                <path
                  d="M23.27 5.31c-.35-2.58-2.62-4.61-5.3-5C17.51.24 15.79 0 11.81 0h-.03C7.8 0 6.95.24 6.5.31 3.88.69 1.5 2.52.92 5.13.64 6.41.61 7.84.66 9.14c.07 1.88.09 3.75.26 5.61.12 1.24.33 2.47.62 3.68.55 2.24 2.78 4.1 4.96 4.86 2.34.79 4.85.92 7.26.38.26-.06.53-.13.79-.21.58-.18 1.27-.39 1.77-.75a.06.06 0 0 0 .02-.04v-1.81a.05.05 0 0 0-.07-.05 20.28 20.28 0 0 1-4.71.55c-2.73 0-3.46-1.28-3.67-1.82a5.59 5.59 0 0 1-.32-1.43.05.05 0 0 1 .07-.05c1.52.36 3.07.54 4.63.54.38 0 .75 0 1.13-.01 1.57-.04 3.22-.12 4.77-.42l.11-.02c2.44-.47 4.75-1.92 4.99-5.6.01-.15.03-1.52.03-1.67 0-.51.17-3.63-.02-5.55zM19.52 14.5h-2.56V8.29c0-1.31-.55-1.98-1.67-1.98-1.23 0-1.85.79-1.85 2.35v3.4h-2.55V8.66c0-1.56-.62-2.35-1.85-2.35-1.11 0-1.67.67-1.67 1.98v6.21H4.82V8.1c0-1.31.34-2.35 1.01-3.12.7-.77 1.61-1.16 2.74-1.16 1.31 0 2.3.5 2.96 1.5l.64 1.06.64-1.06c.66-1 1.65-1.5 2.96-1.5 1.13 0 2.04.4 2.74 1.16.67.77 1.01 1.81 1.01 3.12z"
                />
              </svg>
            {:else if target.key === 'whatsapp'}
              <svg class="h-6 w-6" viewBox="0 0 24 24" fill="currentColor">
                <path
                  d="M17.5 14.4c-.3-.2-1.8-.9-2-1s-.5-.2-.7.1-.8 1-.9 1.1-.4.2-.7 0a8 8 0 0 1-2.4-1.5 9 9 0 0 1-1.6-2c-.2-.4 0-.5.1-.7l.5-.5.3-.5v-.5L9 6.4c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3A2.9 2.9 0 0 0 6.3 8c0 1.3.9 2.5 1 2.7s1.8 2.8 4.4 3.9c1.9.8 2.3.7 2.7.6.7 0 1.8-.7 2-1.4.3-.7.3-1.3.2-1.4zM12 2a10 10 0 0 0-8.5 15.3L2 22l4.8-1.3A10 10 0 1 0 12 2z"
                />
              </svg>
            {:else if target.key === 'telegram'}
              <svg class="h-6 w-6" viewBox="0 0 24 24" fill="currentColor">
                <path
                  d="M21.9 4.3 2.8 11.7c-.9.4-.9 1.6 0 1.9l4.8 1.5 1.9 5.7c.2.6 1 .8 1.5.3l2.6-2.4 4.9 3.6c.6.4 1.4 0 1.5-.7l3-14.4c.2-.9-.7-1.6-1.6-1.3zM9.4 14.3l8.5-5.2c.2-.1.4.2.2.4L11.4 16c-.2.2-.3.5-.3.8l-.2 2.3z"
                />
              </svg>
            {:else if target.key === 'x'}
              <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                <path
                  d="M18.2 2.3h3.3l-7.2 8.3 8.5 11.1h-6.6l-5.2-6.8-6 6.8H1.7l7.7-8.8L1.3 2.3H8l4.7 6.2zm-1.2 17.5h1.8L7.1 4.2H5.1z"
                />
              </svg>
            {:else if target.key === 'facebook'}
              <svg class="h-6 w-6" viewBox="0 0 24 24" fill="currentColor">
                <path
                  d="M22 12a10 10 0 1 0-11.6 9.9v-7H7.9V12h2.5V9.8c0-2.5 1.5-3.9 3.8-3.9 1.1 0 2.2.2 2.2.2v2.5h-1.3c-1.2 0-1.6.8-1.6 1.6V12h2.8l-.4 2.9h-2.3v7A10 10 0 0 0 22 12z"
                />
              </svg>
            {:else if target.key === 'reddit'}
              <svg class="h-6 w-6" viewBox="0 0 24 24" fill="currentColor">
                <path
                  d="M22 11.8c0-1.2-1-2.2-2.2-2.2-.6 0-1.1.2-1.5.6a10.7 10.7 0 0 0-5.5-1.7l.9-4.2 2.9.6a1.6 1.6 0 1 0 .2-1l-3.3-.7c-.2 0-.4.1-.4.3l-1 4.7a10.8 10.8 0 0 0-5.6 1.7 2.2 2.2 0 1 0-2.4 3.6 4 4 0 0 0 0 .6c0 3.2 3.7 5.7 8.3 5.7s8.3-2.5 8.3-5.7v-.6c.7-.4 1.1-1.1 1.1-2zM7.3 13.4a1.6 1.6 0 1 1 3.2 0 1.6 1.6 0 0 1-3.2 0zm8.9 4.2c-1.1 1.1-3.3 1.2-3.9 1.2s-2.8-.1-3.9-1.2a.4.4 0 0 1 .6-.6c.7.7 2.2.9 3.3.9s2.6-.2 3.3-.9a.4.4 0 1 1 .6.6zm-.3-2.6a1.6 1.6 0 1 1 0-3.2 1.6 1.6 0 0 1 0 3.2z"
                />
              </svg>
            {:else if target.key === 'email'}
              <svg
                class="h-6 w-6"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <path stroke-linecap="round" stroke-linejoin="round" d="m3 7 9 6 9-6" />
              </svg>
            {/if}
          </span>
          {target.labelKey ? t(target.labelKey) : target.label}
        </button>
      {/each}
    </div>

    <!-- Fediverse: Instanz-Eingabe (aufgeklappt beim ersten Mal bzw. zum Ändern) -->
    {#if showFediverse}
      <form
        onsubmit={(e) => {
          e.preventDefault();
          shareToFediverse();
        }}
        class="border-line bg-surface-3 mb-4 flex items-center gap-2 rounded-xl border p-1.5 pl-3"
      >
        <input
          bind:this={fediInput}
          bind:value={fediInstance}
          placeholder={t('share.fediverseHint')}
          autocomplete="off"
          spellcheck="false"
          class="min-w-0 flex-1 bg-transparent text-sm text-zinc-300 outline-none"
        />
        <button
          type="submit"
          class="bg-accent hover:bg-accent-hover shrink-0 rounded-lg px-4 py-2 text-sm font-semibold text-white"
        >
          {t('share.fediverseOpen')}
        </button>
      </form>
    {:else if fediInstance}
      <button
        type="button"
        onclick={() => {
          showFediverse = true;
          setTimeout(() => fediInput?.focus(), 50);
        }}
        class="-mt-2 mb-3 text-xs text-zinc-500 hover:text-zinc-300 hover:underline"
      >
        Fediverse: {fediInstance}
      </button>
    {/if}

    <!-- Link + Kopieren -->
    <div class="border-line bg-surface-3 flex items-center gap-2 rounded-xl border p-1.5 pl-3">
      <input
        bind:this={urlInput}
        readonly
        value={shareUrl}
        onclick={() => urlInput?.select()}
        class="min-w-0 flex-1 truncate bg-transparent text-sm text-zinc-300 outline-none"
      />
      <button
        type="button"
        onclick={copyLink}
        class="shrink-0 rounded-lg px-4 py-2 text-sm font-semibold text-white transition-colors {linkCopied
          ? 'bg-emerald-600'
          : 'bg-accent hover:bg-accent-hover'}"
      >
        {#if linkCopied}
          <span
            in:scale={{ duration: 220, start: 0.6, easing: quintOut }}
            class="flex items-center gap-1.5"
          >
            <svg
              class="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.5"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="m5 13 4 4L19 7" />
            </svg>
            {t('share.copied')}
          </span>
        {:else}
          <span>{t('share.copy')}</span>
        {/if}
      </button>
    </div>

    <!-- Einbetten (Videos + offene Livestreams): iframe-Code zum Kopieren -->
    {#if embedUrl && !tv.active}
      <div class="mt-3">
        <button
          type="button"
          onclick={() => (showEmbed = !showEmbed)}
          class="flex items-center gap-1.5 text-sm text-zinc-400 hover:text-zinc-100"
          aria-expanded={showEmbed}
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="m8 9-4 3 4 3M16 9l4 3-4 3M13 6l-2 12"
            />
          </svg>
          {t('share.embed')}
        </button>
        {#if showEmbed}
          <div
            class="border-line bg-surface-3 mt-2 flex items-start gap-2 rounded-xl border p-1.5 pl-3"
          >
            <textarea
              readonly
              rows="3"
              onclick={(e) => e.currentTarget.select()}
              class="min-w-0 flex-1 resize-none bg-transparent font-mono text-xs text-zinc-300 outline-none"
              >{embedCode}</textarea
            >
            <button
              type="button"
              onclick={copyEmbed}
              class="shrink-0 rounded-lg px-4 py-2 text-sm font-semibold text-white transition-colors {embedCopied
                ? 'bg-emerald-600'
                : 'bg-accent hover:bg-accent-hover'}"
            >
              {#if embedCopied}
                <span
                  in:scale={{ duration: 220, start: 0.6, easing: quintOut }}
                  class="flex items-center gap-1.5"
                >
                  <svg
                    class="h-4 w-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2.5"
                  >
                    <path stroke-linecap="round" stroke-linejoin="round" d="m5 13 4 4L19 7" />
                  </svg>
                  {t('share.copied')}
                </span>
              {:else}
                <span>{t('share.copy')}</span>
              {/if}
            </button>
          </div>
          {#if embedTarget?.live}
            <label class="mt-2 flex items-center gap-2 text-sm text-zinc-300">
              <input
                type="checkbox"
                bind:checked={embedAutoplay}
                class="accent-accent h-4 w-4 rounded"
              />
              {t('share.embedAutoplay')}
            </label>
          {/if}
        {/if}
      </div>
    {/if}

    <!-- Anfangen bei (nur bei Videos) -->
    {#if shareState.startAtSeconds != null}
      <label class="mt-4 flex items-center gap-2 text-sm text-zinc-300">
        <input type="checkbox" bind:checked={withTime} class="accent-accent h-4 w-4 rounded" />
        {t('share.startAt')}
        <input
          type="text"
          bind:value={timeStr}
          onfocus={() => (withTime = true)}
          class="border-line bg-surface-3 w-20 rounded-md border px-2 py-1 text-center text-sm tabular-nums outline-none transition-opacity {withTime
            ? ''
            : 'opacity-50'}"
        />
      </label>
    {/if}
  </div>
</div>
