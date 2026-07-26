<script lang="ts">
  // Föderation verwalten: fremde Fediverse-Quellen (PeerTube & Co.) in beiden
  // Richtungen auflisten und entfernen.
  //   „Abonniert"  — unsere Instanz folgt einer fremden Quelle
  //   „Abonnenten" — eine fremde Instanz folgt einem unserer Kanäle
  // Eingehende Follows nimmt MeshTube automatisch an; es gibt hier deshalb keine
  // Warteschlange, „Entfernen" IST die Ablehnung.
  import { apiFetch, resolveUrl } from '$lib/api';
  import { invalidateAll } from '$app/navigation';
  import { formatExactDateTime, formatRelativeTime } from '$lib/format';
  import { t } from '$lib/i18n/index.svelte';
  import { confirmDialog, toast } from '$lib/ui.svelte';
  import type { RemoteFollower, RemoteSource } from './+page';

  let { data } = $props();

  type Tab = 'sources' | 'followers' | 'blocked';
  let tab = $state<Tab>('sources');
  let search = $state('');
  let busy = $state<string | null>(null);
  let newDomain = $state('');

  const q = $derived(search.trim().toLowerCase());
  const sources = $derived(
    data.sources.filter(
      (s) => !q || s.handle.toLowerCase().includes(q) || s.name.toLowerCase().includes(q),
    ),
  );
  const followers = $derived(
    data.followers.filter(
      (f) => !q || f.handle.toLowerCase().includes(q) || f.name.toLowerCase().includes(q),
    ),
  );

  const tabs = $derived<{ key: Tab; label: string }[]>([
    { key: 'sources', label: t('admin.fedTabSources', { n: data.sources.length }) },
    { key: 'followers', label: t('admin.fedTabFollowers', { n: data.followers.length }) },
    { key: 'blocked', label: t('admin.fedTabBlocked', { n: data.overview.blockedDomains.length }) },
  ]);

  async function removeSource(source: RemoteSource) {
    const ok = await confirmDialog({
      title: t('admin.fedRemoveSourceTitle'),
      message: t('admin.fedRemoveSourceMessage', {
        handle: source.handle,
        videos: source.videos,
        subscribers: source.subscribers,
      }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    busy = source.id;
    const res = await apiFetch(`/api/v1/admin/federation/sources/${source.id}`, {
      method: 'DELETE',
    });
    busy = null;
    if (res.ok) toast(t('admin.fedSourceRemoved'), 'success');
    else toast(t('admin.deleteFailed'), 'error');
    await invalidateAll();
  }

  async function removeFollower(follower: RemoteFollower) {
    const ok = await confirmDialog({
      title: t('admin.fedRemoveFollowerTitle'),
      message: t('admin.fedRemoveFollowerMessage', { handle: follower.handle }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    busy = follower.remoteActorId;
    const res = await apiFetch(`/api/v1/admin/federation/followers/${follower.remoteActorId}`, {
      method: 'DELETE',
    });
    busy = null;
    if (res.ok) toast(t('admin.fedFollowerRemoved'), 'success');
    else toast(t('admin.deleteFailed'), 'error');
    await invalidateAll();
  }

  async function blockDomain(domain: string) {
    const ok = await confirmDialog({
      title: t('admin.fedBlockDomainTitle'),
      message: t('admin.fedBlockDomainMessage', { domain }),
      confirmLabel: t('admin.fedBlock'),
      danger: true,
    });
    if (!ok) return;
    busy = domain;
    const res = await apiFetch('/api/v1/admin/federation/blocked-domains', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ domain }),
    });
    busy = null;
    if (res.ok) {
      const body = (await res.json()) as { removed: number };
      toast(t('admin.fedDomainBlocked', { n: body.removed }), 'success');
      newDomain = '';
    } else {
      toast(t('admin.saveFailed'), 'error');
    }
    await invalidateAll();
  }

  async function unblockDomain(domain: string) {
    busy = domain;
    const res = await apiFetch(
      `/api/v1/admin/federation/blocked-domains/${encodeURIComponent(domain)}`,
      { method: 'DELETE' },
    );
    busy = null;
    if (res.ok) toast(t('admin.fedDomainUnblocked'), 'success');
    else toast(t('admin.saveFailed'), 'error');
    await invalidateAll();
  }
</script>

<svelte:head>
  <title>{t('admin.pageTitleFederation')}</title>
</svelte:head>

{#snippet actorCell(actor: { handle: string; name: string; avatarUrl: string | null; domain: string; domainBlocked: boolean }, uri?: string)}
  <div class="flex min-w-0 items-center gap-3">
    <div class="bg-surface-3 h-9 w-9 shrink-0 overflow-hidden rounded-full">
      {#if actor.avatarUrl}
        <img src={resolveUrl(actor.avatarUrl)} alt="" class="h-full w-full object-cover" />
      {:else}
        <div
          class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-xs font-bold text-white"
        >
          {actor.name.slice(0, 1).toUpperCase()}
        </div>
      {/if}
    </div>
    <div class="min-w-0">
      <p class="truncate text-sm font-medium">{actor.name}</p>
      <p class="truncate text-xs text-zinc-500">
        {#if uri}
          <a href={uri} target="_blank" rel="noopener noreferrer nofollow" class="hover:underline">
            {actor.handle} ↗
          </a>
        {:else}
          {actor.handle}
        {/if}
      </p>
    </div>
    {#if actor.domainBlocked}
      <span class="shrink-0 rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-400">
        {t('admin.fedBlocked')}
      </span>
    {/if}
  </div>
{/snippet}

<div class="space-y-5">
  {#if !data.overview.federationEnabled}
    <p
      class="border-line bg-surface-2/40 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-300"
    >
      {t('admin.fedDisabledHint')}
    </p>
  {/if}

  <!-- Kennzahlen -->
  <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
    {#each [
      { label: t('admin.fedStatSources'), value: data.overview.sources },
      { label: t('admin.fedStatDomains'), value: data.overview.domains },
      { label: t('admin.fedStatVideos'), value: data.overview.remoteVideos },
      { label: t('admin.fedStatFollowers'), value: data.overview.followers },
    ] as stat (stat.label)}
      <div class="border-line bg-surface-2/50 rounded-xl border p-3">
        <p class="text-xs text-zinc-500">{stat.label}</p>
        <p class="text-xl font-bold tabular-nums">{stat.value}</p>
      </div>
    {/each}
  </div>

  <div class="flex flex-wrap items-center gap-3">
    <div class="border-line bg-surface-2 flex gap-1 rounded-xl border p-1">
      {#each tabs as item (item.key)}
        <button
          type="button"
          onclick={() => (tab = item.key)}
          class="rounded-lg px-3 py-1.5 text-sm font-medium transition-colors {tab === item.key
            ? 'bg-surface-3 text-zinc-100'
            : 'text-zinc-400 hover:text-zinc-100'}"
        >
          {item.label}
        </button>
      {/each}
    </div>
    {#if tab !== 'blocked'}
      <input
        type="search"
        bind:value={search}
        placeholder={t('admin.fedSearch')}
        class="border-line bg-surface-2 focus:border-accent min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm outline-none sm:max-w-xs"
      />
    {/if}
  </div>

  {#if tab === 'sources'}
    <p class="text-sm text-zinc-400">{t('admin.fedSourcesIntro')}</p>
    {#if sources.length === 0}
      <p class="text-sm text-zinc-500">{t('admin.fedNoSources')}</p>
    {:else}
      <!-- Mobil: gestapelte Karten (kein horizontales Scrollen) -->
      <div class="space-y-2 md:hidden">
        {#each sources as source (source.id)}
          <div class="border-line bg-surface-2/40 rounded-xl border p-3">
            {@render actorCell(source, source.uri)}
            <div class="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-500">
              <span>{t('admin.fedColVideos')}: {source.videos}</span>
              <span>{t('admin.fedColSubscribers')}: {source.subscribers}</span>
              <span>{formatRelativeTime(source.createdAt)}</span>
            </div>
            <div class="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy === source.id}
                onclick={() => void removeSource(source)}
                class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-xs font-medium text-red-400 disabled:opacity-50"
              >
                {t('common.delete')}
              </button>
              {#if !source.domainBlocked}
                <button
                  type="button"
                  disabled={busy === source.domain}
                  onclick={() => void blockDomain(source.domain)}
                  class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                >
                  {t('admin.fedBlockDomain')}
                </button>
              {/if}
            </div>
          </div>
        {/each}
      </div>

      <div class="border-line bg-surface-2/40 hidden overflow-x-auto rounded-2xl border md:block">
        <table class="w-full min-w-[760px] text-left text-sm">
          <thead class="border-line text-xs text-zinc-500 uppercase">
            <tr class="border-b">
              <th class="px-4 py-3 font-medium">{t('admin.fedColSource')}</th>
              <th class="px-4 py-3 font-medium">{t('admin.fedColVideos')}</th>
              <th class="px-4 py-3 font-medium">{t('admin.fedColSubscribers')}</th>
              <th class="px-4 py-3 font-medium">{t('admin.fedColLastFetch')}</th>
              <th class="px-4 py-3 font-medium">{t('admin.fedColCreated')}</th>
              <th class="px-4 py-3 text-right font-medium">{t('admin.fedColActions')}</th>
            </tr>
          </thead>
          <tbody>
            {#each sources as source (source.id)}
              <tr class="border-line/70 border-b last:border-0">
                <td class="px-4 py-3">{@render actorCell(source, source.uri)}</td>
                <td class="px-4 py-3 tabular-nums">{source.videos}</td>
                <td class="px-4 py-3 tabular-nums">
                  {source.subscribers}
                  {#if source.subscribers > 0 && source.accepted < source.subscribers}
                    <span class="ml-1 text-xs text-amber-400">
                      ({t('admin.fedPending', { n: source.subscribers - source.accepted })})
                    </span>
                  {/if}
                </td>
                <td class="px-4 py-3 text-zinc-400">
                  {source.lastFetchedAt ? formatRelativeTime(source.lastFetchedAt) : '—'}
                </td>
                <td class="px-4 py-3 text-zinc-400">{formatExactDateTime(source.createdAt)}</td>
                <td class="px-4 py-3">
                  <div class="flex justify-end gap-2">
                    {#if !source.domainBlocked}
                      <button
                        type="button"
                        disabled={busy === source.domain}
                        onclick={() => void blockDomain(source.domain)}
                        class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap disabled:opacity-50"
                      >
                        {t('admin.fedBlockDomain')}
                      </button>
                    {/if}
                    <button
                      type="button"
                      disabled={busy === source.id}
                      onclick={() => void removeSource(source)}
                      class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap text-red-400 disabled:opacity-50"
                    >
                      {t('common.delete')}
                    </button>
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {:else if tab === 'followers'}
    <p class="text-sm text-zinc-400">{t('admin.fedFollowersIntro')}</p>
    {#if followers.length === 0}
      <p class="text-sm text-zinc-500">{t('admin.fedNoFollowers')}</p>
    {:else}
      <div class="space-y-2 md:hidden">
        {#each followers as follower (follower.remoteActorId)}
          <div class="border-line bg-surface-2/40 rounded-xl border p-3">
            {@render actorCell(follower)}
            <p class="mt-2 truncate text-xs text-zinc-500">
              {t('admin.fedColChannels')}: {follower.channels.map((c) => c.name).join(', ')}
            </p>
            <div class="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy === follower.remoteActorId}
                onclick={() => void removeFollower(follower)}
                class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-xs font-medium text-red-400 disabled:opacity-50"
              >
                {t('common.delete')}
              </button>
              {#if !follower.domainBlocked}
                <button
                  type="button"
                  disabled={busy === follower.domain}
                  onclick={() => void blockDomain(follower.domain)}
                  class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                >
                  {t('admin.fedBlockDomain')}
                </button>
              {/if}
            </div>
          </div>
        {/each}
      </div>

      <div class="border-line bg-surface-2/40 hidden overflow-x-auto rounded-2xl border md:block">
        <table class="w-full min-w-[720px] text-left text-sm">
          <thead class="border-line text-xs text-zinc-500 uppercase">
            <tr class="border-b">
              <th class="px-4 py-3 font-medium">{t('admin.fedColFollower')}</th>
              <th class="px-4 py-3 font-medium">{t('admin.fedColChannels')}</th>
              <th class="px-4 py-3 font-medium">{t('admin.fedColCreated')}</th>
              <th class="px-4 py-3 text-right font-medium">{t('admin.fedColActions')}</th>
            </tr>
          </thead>
          <tbody>
            {#each followers as follower (follower.remoteActorId)}
              <tr class="border-line/70 border-b last:border-0">
                <td class="px-4 py-3">{@render actorCell(follower)}</td>
                <td class="px-4 py-3">
                  <div class="flex flex-wrap gap-1">
                    {#each follower.channels as channel (channel.id)}
                      <a
                        href="/channel/@{channel.handle}"
                        class="bg-surface-3 hover:bg-line rounded-full px-2 py-0.5 text-xs"
                      >
                        {channel.name}
                      </a>
                    {/each}
                  </div>
                </td>
                <td class="px-4 py-3 text-zinc-400">{formatExactDateTime(follower.createdAt)}</td>
                <td class="px-4 py-3">
                  <div class="flex justify-end gap-2">
                    {#if !follower.domainBlocked}
                      <button
                        type="button"
                        disabled={busy === follower.domain}
                        onclick={() => void blockDomain(follower.domain)}
                        class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap disabled:opacity-50"
                      >
                        {t('admin.fedBlockDomain')}
                      </button>
                    {/if}
                    <button
                      type="button"
                      disabled={busy === follower.remoteActorId}
                      onclick={() => void removeFollower(follower)}
                      class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap text-red-400 disabled:opacity-50"
                    >
                      {t('common.delete')}
                    </button>
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {:else}
    <p class="text-sm text-zinc-400">{t('admin.fedBlockedIntro')}</p>
    <form
      onsubmit={(e) => {
        e.preventDefault();
        if (newDomain.trim()) void blockDomain(newDomain);
      }}
      class="flex flex-wrap items-end gap-2"
    >
      <input
        type="text"
        bind:value={newDomain}
        placeholder="peertube.example.org"
        class="border-line bg-surface-2 focus:border-accent min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm outline-none sm:max-w-xs"
      />
      <button
        type="submit"
        disabled={!newDomain.trim() || busy !== null}
        class="bg-accent hover:bg-accent-hover rounded-lg px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
      >
        {t('admin.fedBlock')}
      </button>
    </form>
    {#if data.overview.blockedDomains.length === 0}
      <p class="text-sm text-zinc-500">{t('admin.fedNoBlocked')}</p>
    {:else}
      <div class="space-y-2">
        {#each data.overview.blockedDomains as domain (domain)}
          <div
            class="border-line bg-surface-2/40 flex items-center gap-3 rounded-xl border px-3 py-2"
          >
            <span class="min-w-0 flex-1 truncate font-mono text-sm">{domain}</span>
            <button
              type="button"
              disabled={busy === domain}
              onclick={() => void unblockDomain(domain)}
              class="border-line hover:bg-surface-3 shrink-0 rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
            >
              {t('admin.fedUnblock')}
            </button>
          </div>
        {/each}
      </div>
    {/if}
  {/if}
</div>
