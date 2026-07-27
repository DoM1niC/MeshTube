<script lang="ts">
  // Wer folgt meinen Kanälen? Lokale Abonnenten und föderierte Follower in einer
  // Liste — föderierte tragen ihre Instanz (@domain) und verlinken auf das
  // Profil dort. Sichtbar nur für Inhaber/Bearbeiter (Server prüft das).
  import { apiFetch, resolveUrl } from '$lib/api';
  import LiveAvatar from '$lib/components/LiveAvatar.svelte';
  import Select from '$lib/components/Select.svelte';
  import { formatDate, formatExactDateTime } from '$lib/format';
  import { t } from '$lib/i18n/index.svelte';
  import { instanceName, pageTitle } from '$lib/instance.svelte';
  import { tooltip } from '$lib/tooltip';
  import type { StudioSubscriber, StudioSubscriberList } from './+page';

  let { data } = $props();

  let items = $state<StudioSubscriber[]>([...data.subscribers.items]);
  let total = $state(data.subscribers.total);
  let nextCursor = $state<number | null>(data.subscribers.nextCursor);
  let query = $state('');
  // '' = alle Kanäle; sonst die Kanal-ID (der Server filtert, nicht der Client —
  // sonst stimmte die Zählung bei mehreren Seiten nicht).
  let channelFilter = $state('');
  let loading = $state(false);
  let searchTimer: ReturnType<typeof setTimeout> | undefined;

  const channelOptions = $derived([
    { value: '', label: t('studio.allChannels') },
    ...data.channels.map((c) => ({ value: c.id, label: c.name })),
  ]);

  async function fetchPage(cursor: number | null): Promise<StudioSubscriberList> {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokaler Query-Builder, kein reaktiver State
    const params = new URLSearchParams();
    if (query.trim()) params.set('q', query.trim());
    if (channelFilter) params.set('channelId', channelFilter);
    if (cursor !== null) params.set('cursor', String(cursor));
    const res = await apiFetch(`/api/v1/channels/subscribers?${params.toString()}`);
    if (!res.ok) return { items: [], nextCursor: null, total: 0 };
    return (await res.json()) as StudioSubscriberList;
  }

  async function reload() {
    loading = true;
    const page = await fetchPage(null);
    items = page.items;
    total = page.total;
    nextCursor = page.nextCursor;
    loading = false;
  }

  function onSearchInput() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(reload, 250);
  }

  async function loadMore() {
    if (nextCursor === null || loading) return;
    loading = true;
    const page = await fetchPage(nextCursor);
    items = [...items, ...page.items];
    nextCursor = page.nextCursor;
    loading = false;
  }
</script>

<svelte:head>
  <title>{pageTitle(t('studio.subscribersHeading'))}</title>
</svelte:head>

<div class="mb-5 flex flex-wrap items-center justify-between gap-3">
  <h1 class="flex items-center gap-2 text-2xl font-bold">
    <svg
      class="h-6 w-6 text-zinc-400"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
    >
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M15 19.5a6 6 0 0 0-12 0M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zm12 8.5a5 5 0 0 0-4-4.9M16.5 10.9a3.5 3.5 0 0 0 0-6.8"
      />
    </svg>
    {t('studio.subscribersHeading')}
  </h1>
  <a href="/studio" class="border-line hover:bg-surface-3 rounded-full border px-4 py-1.5 text-sm">
    ← Studio
  </a>
</div>

<div class="mb-4 flex flex-wrap items-center gap-3">
  <input
    type="search"
    bind:value={query}
    oninput={onSearchInput}
    placeholder={t('studio.subscribersSearchPlaceholder')}
    class="border-line bg-surface-2 focus:border-accent w-full max-w-sm rounded-lg border px-3 py-2 text-sm outline-none"
  />
  {#if data.channels.length > 1}
    <Select
      bind:value={channelFilter}
      options={channelOptions}
      onChange={() => void reload()}
      class="border-line bg-surface-2 focus:border-accent w-full max-w-52 rounded-lg border px-3 py-2 text-sm outline-none"
    />
  {/if}
  <span class="text-sm text-zinc-400">
    {total === 1
      ? t('studio.subscriberCountOne')
      : t('studio.subscriberCountMany', { count: total })}
  </span>
</div>

{#if items.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">{t('studio.noSubscribers')}</p>
    <p class="mt-1 text-sm">{t('studio.subscribersAppearHere')}</p>
  </div>
{:else}
  <ul class="border-line divide-line bg-surface-2/40 divide-y overflow-hidden rounded-2xl border">
    {#each items as sub (sub.id)}
      <li class="flex items-center gap-3 p-3 sm:gap-4 sm:p-4">
        <LiveAvatar
          avatarUrl={sub.avatarUrl}
          name={sub.name}
          pill={false}
          size="h-10 w-10 sm:h-11 sm:w-11"
          initialClass="text-sm"
        />
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-baseline gap-x-1.5">
            {#if sub.profileUrl}
              <a
                href={sub.kind === 'remote' ? sub.profileUrl : resolveUrl(sub.profileUrl)}
                target={sub.kind === 'remote' ? '_blank' : undefined}
                rel={sub.kind === 'remote' ? 'noopener noreferrer' : undefined}
                class="hover:text-accent truncate font-semibold transition-colors"
              >
                {sub.name}
              </a>
            {:else}
              <span class="truncate font-semibold">{sub.name}</span>
            {/if}
            {#if sub.kind === 'remote'}
              <!-- Föderiert: Instanz sichtbar machen (wie im Fediverse üblich) -->
              <span class="text-xs text-zinc-500">{sub.handle}</span>
              <svg
                class="h-3 w-3 shrink-0 text-zinc-500"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                aria-hidden="true"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  d="M14 5h5v5M19 5l-8 8M18 14v5H5V6h5"
                />
              </svg>
            {:else if sub.handle}
              <span class="text-xs text-zinc-500">{sub.handle}</span>
            {/if}
          </div>
          <p class="truncate text-sm text-zinc-400">
            {t('studio.subscribedToChannel', { channel: sub.channel.name })}
          </p>
        </div>
        <span
          class="shrink-0 text-xs text-zinc-500"
          use:tooltip={formatExactDateTime(sub.subscribedAt)}
        >
          {formatDate(sub.subscribedAt)}
        </span>
      </li>
    {/each}
  </ul>

  {#if nextCursor !== null}
    <div class="mt-4 flex justify-center">
      <button
        type="button"
        onclick={loadMore}
        disabled={loading}
        class="border-line hover:bg-surface-3 rounded-full border px-5 py-2 text-sm disabled:opacity-50"
      >
        {loading ? t('common.loading') : t('common.loadMore')}
      </button>
    </div>
  {/if}
{/if}

<p class="mt-6 text-xs text-zinc-500">
  {t('studio.subscribersPrivacyHint', { instance: instanceName() })}
</p>
