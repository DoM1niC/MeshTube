<script lang="ts">
  import { untrack } from 'svelte';
  // Wer folgt meinen Kanälen? Lokale Abonnenten und föderierte Follower in einer
  // Liste — föderierte tragen ihre Instanz (@domain) und verlinken auf das
  // Profil dort. Sichtbar nur für Inhaber/Bearbeiter (Server prüft das).
  import { apiFetch, pageUrl, resolveUrl } from '#lib/api.ts';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import Select from '#lib/components/Select.svelte';
  import { formatDate, formatExactDateTime } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { instanceName, pageTitle } from '#lib/instance.svelte.ts';
  import { tooltip } from '#lib/tooltip.ts';
  import { toast } from '#lib/ui.svelte.ts';
  import type { StudioSubscriber, StudioSubscriberList } from './+page';

  let { data } = $props();

  let items = $state<StudioSubscriber[]>(untrack(() => [...data.subscribers.items]));
  let total = $state(untrack(() => data.subscribers.total));
  let nextCursor = $state<number | null>(untrack(() => data.subscribers.nextCursor));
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
    const res = await apiFetch(`/api/v1/channels/subscribers?${params.toString()}`).catch(
      () => null,
    );
    if (!res?.ok) return { items: [], nextCursor: null, total: 0 };
    return (await res.json()) as StudioSubscriberList;
  }

  // Zähler gegen veraltete Antworten: Die Antwort auf eine ältere Suche darf
  // die der neueren nicht überschreiben.
  let listSeq = 0;

  async function reload() {
    const seq = ++listSeq;
    loading = true;
    try {
      const page = await fetchPage(null);
      if (seq !== listSeq) return;
      items = page.items;
      total = page.total;
      nextCursor = page.nextCursor;
    } catch {
      /* Netzfehler: Liste bleibt stehen */
    } finally {
      if (seq === listSeq) loading = false;
    }
  }

  function onSearchInput() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(reload, 250);
  }

  // Adresse des Abonnenten-Profils kopieren: lokal die Kanalseite dieser
  // Instanz (absolut, damit sie außerhalb der App funktioniert), föderiert die
  // Profil-URL der fremden Instanz.
  async function copyProfileUrl(sub: StudioSubscriber) {
    if (!sub.profileUrl) return;
    const url = sub.kind === 'remote' ? sub.profileUrl : pageUrl(sub.profileUrl);
    try {
      await navigator.clipboard.writeText(url);
      toast(t('studio.subscriberUrlCopied'), 'success');
    } catch {
      toast(t('share.copyManually'), 'info');
    }
  }

  async function loadMore() {
    if (nextCursor === null || loading) return;
    const seq = listSeq;
    loading = true;
    try {
      const page = await fetchPage(nextCursor);
      if (seq !== listSeq) return;
      items = [...items, ...page.items];
      nextCursor = page.nextCursor;
    } catch {
      /* Netzfehler: „Mehr laden" bleibt für einen neuen Versuch stehen */
    } finally {
      if (seq === listSeq) loading = false;
    }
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
      <li class="flex items-start gap-3 p-3 sm:items-center sm:gap-4 sm:p-4">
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
              <!-- Name + Handle + Pfeil bilden EINEN Link: das Symbol allein war
                   nicht klickbar und wurde für einen Kopier-Knopf gehalten. -->
              <a
                href={sub.kind === 'remote' ? sub.profileUrl : resolveUrl(sub.profileUrl)}
                target={sub.kind === 'remote' ? '_blank' : undefined}
                rel={sub.kind === 'remote' ? 'noopener noreferrer' : undefined}
                class="hover:text-accent-text inline-flex min-w-0 items-baseline gap-1.5 transition-colors"
              >
                <span class="truncate font-semibold">{sub.name}</span>
                {#if sub.handle}
                  <span class="truncate text-xs text-zinc-500">{sub.handle}</span>
                {/if}
                {#if sub.kind === 'remote'}
                  <svg
                    class="h-3 w-3 shrink-0 self-center text-zinc-500"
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
                {/if}
              </a>
            {:else}
              <span class="truncate font-semibold">{sub.name}</span>
              {#if sub.handle}
                <span class="truncate text-xs text-zinc-500">{sub.handle}</span>
              {/if}
            {/if}
          </div>
          <p class="truncate text-sm text-zinc-400">
            {t('studio.subscribedToChannel', { channel: sub.channel.name })}
          </p>
          <!-- Mobil hat rechts kein Platz für das Datum — es rutscht unter den Text -->
          <p class="mt-0.5 text-xs text-zinc-500 sm:hidden">{formatDate(sub.subscribedAt)}</p>
        </div>
        {#if sub.profileUrl}
          <button
            type="button"
            onclick={() => copyProfileUrl(sub)}
            aria-label={t('studio.copySubscriberUrl')}
            use:tooltip={t('studio.copySubscriberUrl')}
            class="hover:bg-surface-3 -m-1 shrink-0 rounded-lg p-2 text-zinc-400 transition-colors hover:text-zinc-100"
          >
            <svg
              class="h-4.5 w-4.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              aria-hidden="true"
            >
              <rect x="9" y="9" width="11" height="11" rx="2" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M5 15V5a2 2 0 0 1 2-2h10" />
            </svg>
          </button>
        {/if}
        <span
          class="hidden shrink-0 text-xs text-zinc-500 sm:block"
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
