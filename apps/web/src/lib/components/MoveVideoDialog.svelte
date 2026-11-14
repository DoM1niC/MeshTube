<script lang="ts">
  // Admin-Modal „Video verschieben": Zielkanal per Suche wählen (alle Kanäle der
  // Instanz). Verschieben auf einen fremden Kanal ist ein Besitzerwechsel und
  // wird in der Liste kenntlich gemacht.
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { fade, scale } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { toast } from '#lib/ui.svelte.ts';
  import { registerDismiss } from '#lib/backButton.ts';

  interface AdminChannel {
    id: string;
    handle: string;
    name: string;
    avatarUrl: string | null;
    owner: { email: string; displayName: string };
  }

  let {
    video,
    bulkIds,
    open = $bindable(false),
    onmoved,
  }: {
    video: { id: string; title: string; channelId: string } | null;
    /** Massen-Verschieben: gesetzt → statt `video` mehrere IDs auf einmal verschieben */
    bulkIds?: string[];
    open?: boolean;
    onmoved?: () => void;
  } = $props();

  $effect(() => {
    if (open) return registerDismiss(() => (open = false));
  });

  const bulkCount = $derived(bulkIds?.length ?? 0);

  let query = $state('');
  let channels = $state<AdminChannel[]>([]);
  let loading = $state(false);
  let movingId = $state<string | null>(null);
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  // Bei jedem Öffnen frisch laden
  $effect(() => {
    if (open) {
      query = '';
      movingId = null;
      void loadChannels('');
    }
  });

  // Nur die Antwort auf die JÜNGSTE Suche zählt — eine langsame ältere
  // überschriebe sonst die Treffer zur aktuellen Eingabe
  let loadSeq = 0;
  async function loadChannels(q: string) {
    const seq = ++loadSeq;
    loading = true;
    try {
      const res = await apiFetch(`/api/v1/admin/channels${q ? `?q=${encodeURIComponent(q)}` : ''}`);
      // Endpoint liefert paginiert: { items, nextCursor }
      const body = res.ok ? ((await res.json()) as { items: AdminChannel[] }) : { items: [] };
      if (seq === loadSeq) channels = body.items ?? [];
    } catch {
      if (seq === loadSeq) channels = [];
    } finally {
      if (seq === loadSeq) loading = false;
    }
  }

  function onSearchInput() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => void loadChannels(query.trim()), 250);
  }

  async function move(channel: AdminChannel) {
    if (movingId) return;
    const ids = bulkCount > 0 ? bulkIds! : video ? [video.id] : [];
    if (ids.length === 0) return;
    movingId = channel.id;
    try {
      let done = 0;
      let failed = 0;
      for (const id of ids) {
        const res = await apiFetch(`/api/v1/admin/videos/${id}/move`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channelId: channel.id }),
        });
        if (res.ok) done++;
        else failed++;
      }
      if (failed === 0)
        toast(t('admin.movedToChannel', { n: done, handle: channel.handle }), 'success');
      else toast(t('admin.movePartial', { done, failed }), 'error');
      open = false;
      onmoved?.();
    } catch {
      toast(t('admin.moveFailed'), 'error');
    } finally {
      movingId = null;
    }
  }

  function onDocumentKeydown(event: KeyboardEvent) {
    if (open && event.key === 'Escape') open = false;
  }
</script>

<svelte:document onkeydown={onDocumentKeydown} />

{#if open && (video || bulkCount > 0)}
  <div
    transition:fade={{ duration: 150 }}
    class="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4"
  >
    <button
      type="button"
      onclick={() => (open = false)}
      class="absolute inset-0 cursor-default"
      aria-label={t('admin.closeDialogAria')}
      tabindex="-1"
    ></button>
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('admin.moveVideoTitle')}
      transition:scale={{ duration: 180, start: 0.95, easing: quintOut }}
      class="border-line bg-surface-2 relative flex max-h-[80vh] w-full max-w-md flex-col rounded-2xl border p-5 shadow-2xl"
    >
      <div class="mb-1 flex items-center justify-between gap-3">
        <h3 class="text-lg font-bold">{t('admin.moveVideoTitle')}</h3>
        <button
          type="button"
          onclick={() => (open = false)}
          class="hover:bg-surface-3 -m-1 rounded-full p-1.5 text-zinc-400 transition-colors hover:text-zinc-100"
          aria-label={t('common.close')}
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <p class="mb-3 line-clamp-1 text-sm text-zinc-400">
        {bulkCount > 0
          ? t('admin.nVideosSelected', { n: bulkCount })
          : t('admin.quotedTitle', { title: video?.title ?? '' })}
      </p>

      <input
        type="search"
        bind:value={query}
        oninput={onSearchInput}
        placeholder={t('admin.searchChannelPlaceholder')}
        class="border-line bg-surface focus:border-accent mb-3 w-full rounded-lg border px-3 py-2 text-sm outline-none"
      />

      <div class="-mx-1 flex-1 overflow-y-auto">
        {#if loading}
          <p class="px-2 py-4 text-sm text-zinc-500">{t('admin.loading')}</p>
        {:else if channels.length === 0}
          <p class="px-2 py-4 text-sm text-zinc-500">{t('admin.moveNoChannels')}</p>
        {:else}
          <div class="space-y-0.5">
            {#each channels as channel (channel.id)}
              {@const isCurrent = bulkCount === 0 && channel.id === video?.channelId}
              <button
                type="button"
                disabled={isCurrent || movingId !== null}
                onclick={() => move(channel)}
                class="hover:bg-surface-3 flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors disabled:opacity-50"
              >
                <div class="bg-surface-3 h-9 w-9 shrink-0 overflow-hidden rounded-full">
                  {#if channel.avatarUrl}
                    <img
                      src={resolveUrl(channel.avatarUrl)}
                      alt=""
                      class="h-full w-full object-cover"
                    />
                  {:else}
                    <div
                      class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-sm font-bold text-white"
                    >
                      {channel.name.slice(0, 1).toUpperCase()}
                    </div>
                  {/if}
                </div>
                <div class="min-w-0 flex-1">
                  <p class="truncate text-sm font-medium">
                    {channel.name}
                    {#if isCurrent}<span class="text-xs text-zinc-500"
                        >{t('admin.currentMarker')}</span
                      >{/if}
                  </p>
                  <p class="truncate text-xs text-zinc-500">
                    @{channel.handle} · {channel.owner.email}
                  </p>
                </div>
                {#if movingId === channel.id}
                  <span class="text-xs text-zinc-400">…</span>
                {/if}
              </button>
            {/each}
          </div>
        {/if}
      </div>
      <p class="mt-3 text-xs text-zinc-500">
        {t('admin.moveHint')}
      </p>
    </div>
  </div>
{/if}
