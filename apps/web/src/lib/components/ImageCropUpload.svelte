<script lang="ts">
  import { untrack } from 'svelte';
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { fade, scale } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  // Nur Typ: cropperjs (Web Components) referenziert HTMLElement beim Modul-Load und
  // crasht im Node-SSR — der Wert wird unten clientseitig dynamisch importiert.
  import type Cropper from 'cropperjs';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { registerDismiss } from '#lib/backButton.ts';

  let {
    endpoint,
    aspect = 1,
    label,
    currentUrl = null,
    shape = 'square',
    fallbackText = '',
    onUpdated,
  }: {
    endpoint: string;
    aspect?: number;
    label?: string;
    currentUrl?: string | null;
    shape?: 'square' | 'round' | 'banner' | 'portrait';
    /** Initiale für den Gradient-Platzhalter, wenn noch kein Bild existiert */
    fallbackText?: string;
    onUpdated?: (url: string) => void;
  } = $props();

  let fileInput: HTMLInputElement | undefined = $state();
  let cropContainer: HTMLDivElement | undefined = $state();
  let cropper: Cropper | null = null;
  let objectUrl = $state<string | null>(null);
  // Writable-Derived: folgt currentUrl (z. B. wenn der Runner fertig wird und
  // das Studio-Polling neu lädt → Vorschau ohne F5), ein frisch hochgeladener
  // Crop überschreibt sie bis zur nächsten Prop-Änderung.
  let preview = $derived(currentUrl);
  let busy = $state(false);
  let error = $state<string | null>(null);

  function onFileSelected(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    error = null;
    objectUrl = URL.createObjectURL(file);
  }

  // Cropper v2 ersetzt das <img> durch eigene Web Components — deshalb
  // verwalten wir den Inhalt des Containers selbst (nicht über Svelte).
  $effect(() => {
    if (!cropContainer || !objectUrl) return;
    const container = cropContainer;
    container.innerHTML = '';
    const img = document.createElement('img');
    img.src = objectUrl;
    // untrack: Ein Sprachwechsel soll den offenen Zuschnitt nicht neu aufbauen
    img.alt = untrack(() => t('studio.cropAlt'));
    container.appendChild(img);

    let disposed = false;
    let ro: ResizeObserver | undefined;

    // cropperjs erst clientseitig laden (SSR-sicher), dann initialisieren.
    void (async () => {
      const CropperClass = (await import('cropperjs')).default;
      if (disposed) return;
      cropper = new CropperClass(img, { container });
      const image = cropper.getCropperImage();
      const selection = cropper.getCropperSelection();
      if (selection) {
        selection.aspectRatio = aspect;
        selection.initialCoverage = 0.95;
      }
      // Einpassen erst, wenn ZWEI Bedingungen erfüllt sind: das Bild ist geladen
      // (sonst kennt Cropper die Bildmaße nicht) UND der gerade eingeblendete
      // Dialog ist vermessen (sonst sitzt das Bild versetzt/zu klein). Deshalb
      // wird erst auf $ready gewartet; ist das Layout dann noch 0, springt ein
      // ResizeObserver ein und passt beim ersten stabilen Frame ein.
      let fitted = false;
      function tryFit() {
        if (fitted || disposed || !image) return;
        const rect = container.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) return; // Layout noch nicht bereit
        fitted = true;
        image.$center('contain');
        selection?.$reset();
        ro?.disconnect();
      }
      if (image) {
        void image.$ready(() => {
          tryFit();
          // Layout beim $ready noch nicht final → auf den ersten Resize warten
          if (!fitted) {
            ro = new ResizeObserver(() => tryFit());
            ro.observe(container);
          }
        });
      }
    })();

    return () => {
      disposed = true;
      ro?.disconnect();
      cropper = null;
      container.innerHTML = '';
    };
  });

  function cancel() {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    cropper = null;
    if (fileInput) fileInput.value = '';
  }

  // Zurück-Geste/-Taste schließt den Zuschnitt, statt die Seite zu verlassen
  $effect(() => {
    if (objectUrl) {
      return registerDismiss(() => {
        if (!busy) cancel();
      });
    }
  });

  async function confirmCrop() {
    const selection = cropper?.getCropperSelection();
    if (!selection || busy) return;
    busy = true;
    error = null;
    try {
      const canvas = await selection.$toCanvas({ width: 2048 });
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/webp', 0.92),
      );
      if (!blob) throw new Error(t('studio.cropFailed'));
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': blob.type || 'image/webp' },
        body: blob,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        throw new Error(body?.error?.message ?? t('studio.uploadFailed'));
      }
      const { url } = (await res.json()) as { url: string };
      preview = url;
      onUpdated?.(url);
      cancel();
    } catch (err) {
      error = err instanceof Error ? err.message : t('upload.unknownError');
    } finally {
      busy = false;
    }
  }
</script>

<div class="flex items-center gap-4">
  <div
    class="border-line bg-surface-3 shrink-0 overflow-hidden border {shape === 'round'
      ? 'h-20 w-20 rounded-full'
      : shape === 'banner'
        ? 'h-16 w-52 rounded-lg'
        : shape === 'portrait'
          ? 'h-32 w-[4.5rem] rounded-lg'
          : 'h-20 w-20 rounded-lg'}"
  >
    {#if preview}
      <img
        src={resolveUrl(preview)}
        alt={t('studio.cropPreview')}
        class="h-full w-full object-cover"
      />
    {:else if fallbackText}
      <div
        class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-xl font-bold text-white"
      >
        {fallbackText.slice(0, 1).toUpperCase()}
      </div>
    {/if}
  </div>
  <div>
    <button
      type="button"
      onclick={() => fileInput?.click()}
      class="border-line bg-surface-3 hover:bg-line rounded-lg border px-4 py-2 text-sm font-medium"
    >
      {label ?? t('studio.cropChangeImage')}
    </button>
    <input
      bind:this={fileInput}
      type="file"
      accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
      class="hidden"
      onchange={onFileSelected}
    />
    {#if error && !objectUrl}
      <p class="mt-1 text-xs text-red-400">{error}</p>
    {/if}
  </div>
</div>

{#if objectUrl}
  <div
    transition:fade={{ duration: 150 }}
    class="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4"
  >
    <div
      transition:scale={{ duration: 180, start: 0.95, easing: quintOut }}
      class="border-line bg-surface-2 w-full max-w-2xl rounded-2xl border p-4"
    >
      <h3 class="mb-3 font-semibold">{t('studio.cropHeading')}</h3>
      <div bind:this={cropContainer} class="crop-container overflow-hidden rounded-lg"></div>
      {#if error}
        <p class="mt-2 text-xs text-red-400">{error}</p>
      {/if}
      <div class="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onclick={cancel}
          class="border-line hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm"
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          onclick={confirmCrop}
          disabled={busy}
          class="bg-accent hover:bg-accent-hover rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {busy ? t('studio.cropUploading') : t('studio.cropApply')}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .crop-container {
    height: min(60vh, 480px);
  }
  .crop-container :global(cropper-canvas) {
    display: block;
    width: 100%;
    height: 100%;
  }
</style>
