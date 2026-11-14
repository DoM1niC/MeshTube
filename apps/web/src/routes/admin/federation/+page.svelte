<script lang="ts">
  // Föderation verwalten: fremde Fediverse-Quellen (PeerTube & Co.) in beiden
  // Richtungen auflisten und entfernen.
  //   „Abonniert"  — unsere Instanz folgt einer fremden Quelle
  //   „Abonnenten" — eine fremde Instanz folgt einem unserer Kanäle
  // Eingehende Follows nimmt MeshTube automatisch an; es gibt hier deshalb keine
  // Warteschlange, „Entfernen" IST die Ablehnung.
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { refreshAll } from '$app/navigation';
  import { formatExactDateTime, formatRelativeTime } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';
  import type { RemoteFollower, RemoteMediaHost, RemoteSource } from './+page';

  let { data } = $props();

  type Tab = 'sources' | 'followers' | 'media' | 'blocked';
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

  const mediaHosts = $derived(
    data.mediaHosts.filter((h) => !q || h.host.toLowerCase().includes(q)),
  );

  const tabs = $derived<{ key: Tab; label: string }[]>([
    { key: 'sources', label: t('admin.fedTabSources', { n: data.sources.length }) },
    { key: 'followers', label: t('admin.fedTabFollowers', { n: data.followers.length }) },
    { key: 'media', label: t('admin.fedTabMedia', { n: data.mediaHosts.length }) },
    { key: 'blocked', label: t('admin.fedTabBlocked', { n: data.overview.blockedDomains.length }) },
  ]);

  /** Klartext-Befund der letzten CORS-Prüfung (Server liefert nur den Code). */
  function mediaStatusLabel(host: RemoteMediaHost): string {
    // Reihenfolge: erst der BEFUND, dann das Urteil. „Nicht erreichbar" und
    // „noch nie geprüft" sind beide corsOk === null, meinen aber Verschiedenes —
    // sonst steht „Noch nicht geprüft" direkt neben „vor wenigen Sekunden".
    if (host.reason === 'unreachable') return t('admin.fedMediaStatusUnreachable');
    if (host.corsOk === true) {
      return host.failures > 0 ? t('admin.fedMediaStatusReports') : t('admin.fedMediaStatusOk');
    }
    if (host.corsOk === null) return t('admin.fedMediaStatusUnknown');
    switch (host.reason) {
      case 'duplicate-header':
        return t('admin.fedMediaStatusDuplicate');
      case 'missing-header':
        return t('admin.fedMediaStatusMissing');
      case 'origin-mismatch':
        return t('admin.fedMediaStatusMismatch');
      default:
        return t('admin.fedMediaStatusBlocked');
    }
  }

  async function setMediaMode(host: RemoteMediaHost, mode: RemoteMediaHost['mode']) {
    busy = host.host;
    const res = await apiFetch(
      `/api/v1/admin/federation/media-hosts/${encodeURIComponent(host.host)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      },
    ).catch(() => null);
    busy = null;
    if (res?.ok) toast(t('admin.fedMediaModeSaved'), 'success');
    else toast(t('admin.saveFailed'), 'error');
    await refreshAll();
    return res?.ok ?? false;
  }

  async function recheckMediaHost(host: RemoteMediaHost) {
    busy = host.host;
    const res = await apiFetch(
      `/api/v1/admin/federation/media-hosts/${encodeURIComponent(host.host)}/recheck`,
      { method: 'POST' },
    ).catch(() => null);
    busy = null;
    if (res?.ok) {
      const body = (await res.json()) as RemoteMediaHost;
      toast(mediaStatusLabel(body), body.corsOk === false ? 'error' : 'success');
    } else {
      toast(t('admin.saveFailed'), 'error');
    }
    await refreshAll();
  }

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
    }).catch(() => null);
    busy = null;
    if (res?.ok) toast(t('admin.fedSourceRemoved'), 'success');
    else toast(t('admin.deleteFailed'), 'error');
    await refreshAll();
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
    }).catch(() => null);
    busy = null;
    if (res?.ok) toast(t('admin.fedFollowerRemoved'), 'success');
    else toast(t('admin.deleteFailed'), 'error');
    await refreshAll();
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
    }).catch(() => null);
    busy = null;
    if (res?.ok) {
      const body = (await res.json()) as { removed: number };
      toast(t('admin.fedDomainBlocked', { n: body.removed }), 'success');
      newDomain = '';
    } else {
      toast(t('admin.saveFailed'), 'error');
    }
    await refreshAll();
  }

  async function unblockDomain(domain: string) {
    busy = domain;
    const res = await apiFetch(
      `/api/v1/admin/federation/blocked-domains/${encodeURIComponent(domain)}`,
      { method: 'DELETE' },
    ).catch(() => null);
    busy = null;
    if (res?.ok) toast(t('admin.fedDomainUnblocked'), 'success');
    else toast(t('admin.saveFailed'), 'error');
    await refreshAll();
  }
</script>

<svelte:head>
  <title>{pageTitle(t('admin.pageTitleFederation'))}</title>
</svelte:head>

{#snippet actorCell(
  actor: {
    handle: string;
    name: string;
    avatarUrl: string | null;
    domain: string;
    domainBlocked: boolean;
  },
  uri?: string,
)}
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
      <span
        class="shrink-0 rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-400"
      >
        {t('admin.fedBlocked')}
      </span>
    {/if}
  </div>
{/snippet}

{#snippet deliveryBadge(host: RemoteMediaHost)}
  {#if host.proxied}
    <span
      class="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-400"
    >
      {t('admin.fedMediaViaProxy')}
    </span>
  {:else}
    <span
      class="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-400"
    >
      {t('admin.fedMediaDirect')}
    </span>
  {/if}
{/snippet}

{#snippet modeSelect(host: RemoteMediaHost)}
  <select
    value={host.mode}
    disabled={busy === host.host}
    onchange={(e) => {
      const el = e.currentTarget;
      // Scheitert das Speichern, muss die Auswahl zurückspringen — sonst zeigt
      // sie einen Zustand, den der Server gar nicht kennt.
      void setMediaMode(host, el.value as RemoteMediaHost['mode']).then((ok) => {
        if (!ok) el.value = host.mode;
      });
    }}
    aria-label={t('admin.fedMediaMode')}
    class="border-line bg-surface-2 focus:border-accent rounded-lg border px-2 py-1.5 text-xs outline-none disabled:opacity-50"
  >
    <option value="auto">{t('admin.fedMediaModeAuto')}</option>
    <option value="always">{t('admin.fedMediaModeAlways')}</option>
    <option value="never">{t('admin.fedMediaModeNever')}</option>
  </select>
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
    {#each [{ label: t('admin.fedStatSources'), value: data.overview.sources }, { label: t('admin.fedStatDomains'), value: data.overview.domains }, { label: t('admin.fedStatVideos'), value: data.overview.remoteVideos }, { label: t('admin.fedStatFollowers'), value: data.overview.followers }] as stat (stat.label)}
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
  {:else if tab === 'media'}
    <p class="text-sm text-zinc-400">{t('admin.fedMediaIntro')}</p>
    {#if mediaHosts.length === 0}
      <p class="text-sm text-zinc-500">{t('admin.fedMediaNone')}</p>
    {:else}
      <!-- Mobil: gestapelte Karten (kein horizontales Scrollen) -->
      <div class="space-y-2 md:hidden">
        {#each mediaHosts as host (host.host)}
          <div class="border-line bg-surface-2/40 rounded-xl border p-3">
            <div class="flex items-center gap-2">
              <span class="min-w-0 flex-1 truncate font-mono text-sm">{host.host}</span>
              {@render deliveryBadge(host)}
            </div>
            <p class="mt-2 text-xs text-zinc-500">
              {mediaStatusLabel(host)}
              {#if host.failures > 0}
                · {t('admin.fedMediaReports', { n: host.failures })}
              {/if}
              {#if host.checkedAt}
                · {formatRelativeTime(host.checkedAt)}
              {/if}
            </p>
            <div class="mt-2 flex flex-wrap items-center gap-2">
              {@render modeSelect(host)}
              <button
                type="button"
                disabled={busy === host.host}
                onclick={() => void recheckMediaHost(host)}
                class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
              >
                {t('admin.fedMediaRecheck')}
              </button>
            </div>
          </div>
        {/each}
      </div>

      <div class="border-line bg-surface-2/40 hidden overflow-x-auto rounded-2xl border md:block">
        <table class="w-full min-w-[760px] text-left text-sm">
          <thead class="border-line text-xs text-zinc-500 uppercase">
            <tr class="border-b">
              <th class="px-4 py-3 font-medium">{t('admin.fedMediaColHost')}</th>
              <th class="px-4 py-3 font-medium">{t('admin.fedMediaColDelivery')}</th>
              <th class="px-4 py-3 font-medium">{t('admin.fedMediaColStatus')}</th>
              <th class="px-4 py-3 font-medium">{t('admin.fedMediaColChecked')}</th>
              <th class="px-4 py-3 text-right font-medium">{t('admin.fedColActions')}</th>
            </tr>
          </thead>
          <tbody>
            {#each mediaHosts as host (host.host)}
              <tr class="border-line/70 border-b last:border-0">
                <td class="px-4 py-3 font-mono">{host.host}</td>
                <td class="px-4 py-3">{@render deliveryBadge(host)}</td>
                <td class="px-4 py-3 text-zinc-400">
                  {mediaStatusLabel(host)}
                  {#if host.failures > 0}
                    <span class="ml-1 text-xs text-amber-400">
                      ({t('admin.fedMediaReports', { n: host.failures })})
                    </span>
                  {/if}
                </td>
                <td class="px-4 py-3 text-zinc-400">
                  {host.checkedAt ? formatRelativeTime(host.checkedAt) : '—'}
                </td>
                <td class="px-4 py-3">
                  <div class="flex items-center justify-end gap-2">
                    {@render modeSelect(host)}
                    <button
                      type="button"
                      disabled={busy === host.host}
                      onclick={() => void recheckMediaHost(host)}
                      class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-xs font-medium whitespace-nowrap disabled:opacity-50"
                    >
                      {t('admin.fedMediaRecheck')}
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
