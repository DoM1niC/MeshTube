<script lang="ts">
  import { notifySubscriptionsChanged } from '#lib/subscriptionSignal.svelte.ts';
  import { apiFetch } from '#lib/api.ts';
  import { fade } from 'svelte/transition';
  import { refreshAll } from '$app/navigation';
  import { t } from '#lib/i18n/index.svelte.ts';
  import HorizontalScroller from '#lib/components/HorizontalScroller.svelte';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import LoginPrompt from '#lib/components/LoginPrompt.svelte';
  import PullToRefresh from '#lib/components/PullToRefresh.svelte';
  import RemoteShortCard from '#lib/components/RemoteShortCard.svelte';
  import RemoteVideoCard from '#lib/components/RemoteVideoCard.svelte';
  import ShortCard from '#lib/components/ShortCard.svelte';
  import VideoCard from '#lib/components/VideoCard.svelte';
  import type { FeedItem, RemoteSubscription, RemoteVideo } from '#lib/subscriptions.ts';
  import type { PublicVideo } from '@meshtube/shared';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';

  let { data } = $props();

  // Föderierte Shorts wandern in die Shorts-Reihe (Hochformat) statt ins
  // Video-Grid. NICHT nach Datum neu sortieren: Der Server liefert die lokalen
  // Abo-Shorts bereits gemischt (Kanal-Vielfalt + Rotation), ein Re-Sort nach
  // publishedAt warf genau diese Arbeit weg und machte aus der Reihe wieder
  // „neueste zuerst" — bei jedem Neuladen dieselben Kacheln.
  // Shorts gehören in die Shorts-Reihe, NICHT zusätzlich ins Video-Grid.
  //
  // Die Bedingung schloss vorher nur FÖDERIERTE Shorts aus. Lokale blieben im
  // Grid — und weil `data.shorts` (die Reihe) dieselben Abo-Shorts lädt wie
  // `/subscriptions/feed` (das Grid) liefert, stand jeder lokale Short der
  // abonnierten Kanäle zweimal auf der Seite: oben in der Reihe, unten im Grid.
  // Der Rest der App macht es schon so — die Startseite holt ihr Grid mit
  // `type=video` und bekommt Shorts gar nicht erst.
  const gridFeed = $derived(data.feed.filter((i) => !i.video.isShort));
  const mixedShorts = $derived.by(() => {
    const local = data.shorts.map((v) => ({ remote: false as const, video: v }));
    const remote = data.feed
      .filter((i): i is Extract<FeedItem, { remote: true }> => i.remote && i.video.isShort)
      .map((i) => ({ remote: true as const, video: i.video }));
    // Die föderierte Quelle (/subscriptions/feed) ist eine Chronik und kennt
    // keine Rotation — deshalb hier ein Startversatz aus dem Seed der Seite,
    // sonst stehen dort dauerhaft dieselben vier Kacheln.
    const rotated =
      remote.length > 1
        ? [
            ...remote.slice(data.shortsSeed % remote.length),
            ...remote.slice(0, data.shortsSeed % remote.length),
          ]
        : remote;
    // Reißverschluss statt Sortierung: beide Quellen kommen dran, und die
    // Reihenfolge innerhalb einer Quelle bleibt so, wie sie gedacht war.
    const out: ({ remote: false; video: PublicVideo } | { remote: true; video: RemoteVideo })[] =
      [];
    for (let i = 0; i < Math.max(local.length, rotated.length); i++) {
      if (local[i]) out.push(local[i]!);
      if (rotated[i]) out.push(rotated[i]!);
    }
    return out;
  });

  let remoteHandle = $state('');
  let adding = $state(false);
  let refreshing = $state(false);

  // Remote-Videos aktiv aus den Outboxen der abonnierten Kanäle nachladen
  // (Pull) — nötig, weil nicht-öffentliche Instanzen keine Push-Updates erhalten.
  async function refreshFeed() {
    if (refreshing) return;
    refreshing = true;
    // Netzfehler darf den Knopf nicht für immer sperren (refreshing bliebe true)
    const res = await apiFetch('/api/v1/subscriptions/refresh', { method: 'POST' })
      .catch(() => null)
      .finally(() => (refreshing = false));
    if (res?.ok) {
      const body = (await res.json().catch(() => null)) as { refreshed?: number } | null;
      toast(
        body?.refreshed ? t('feed.remoteRefreshed', { n: body.refreshed }) : t('feed.noNewVideos'),
        'success',
      );
      await refreshAll();
    } else {
      toast(t('feed.refreshFailed'), 'error');
    }
  }

  // Pull-to-Refresh: schneller lokaler Reload (Spinner bleibt kurz). Der teure
  // Remote-Outbox-Pull (Netz-Roundtrips zu ALLEN abonnierten Fediverse-Instanzen)
  // läuft im Hintergrund weiter und lädt bei Abschluss erneut (der „Aktualisieren"-
  // Button zeigt den Fortschritt) — so hängt die Geste nicht sekundenlang.
  function pullRefresh(): Promise<void> {
    void refreshFeed();
    return refreshAll();
  }

  async function addRemote(event: SubmitEvent) {
    event.preventDefault();
    const handle = remoteHandle.trim();
    if (!handle || adding) return;
    adding = true;
    const res = await apiFetch('/api/v1/subscriptions/remote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle }),
    })
      .catch(() => null)
      .finally(() => (adding = false));
    const body = (await res?.json().catch(() => null)) as {
      remote?: { name?: string };
      error?: { message?: string };
    } | null;
    if (res?.ok) {
      notifySubscriptionsChanged();
      toast(t('feed.subscribed', { name: body?.remote?.name ?? handle }), 'success');
      remoteHandle = '';
      await refreshAll();
    } else {
      toast(body?.error?.message ?? t('feed.remoteSubscribeFailed'), 'error');
    }
  }

  async function removeRemote(remote: RemoteSubscription) {
    const ok = await confirmDialog({
      title: t('feed.unsubscribeTitle'),
      message: t('feed.unsubscribeMessage', {
        name: remote.name,
        handle: remote.handle,
        domain: remote.domain,
      }),
      confirmLabel: t('feed.unsubscribe'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/subscriptions/remote/${remote.id}`, {
      method: 'DELETE',
    }).catch(() => null);
    if (res?.ok) {
      toast(t('feed.unsubscribed', { name: remote.name }), 'success');
      notifySubscriptionsChanged();
      await refreshAll();
    } else {
      const body = (await res?.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      toast(body?.error?.message ?? t('feed.unsubscribeFailed'), 'error');
    }
  }
</script>

<svelte:head>
  <title>{t('nav.subscriptions')} — {instanceName()}</title>
</svelte:head>

{#if !data.loggedIn}
  <LoginPrompt title={t('feed.subsLoginTitle')} message={t('feed.subsLoginMessage')} />
{:else}
  <PullToRefresh onRefresh={pullRefresh} />

  <h1 class="flex items-center gap-2 text-xl font-bold">
    <svg
      class="text-accent-text h-6 w-6"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
    >
      <path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 10h16M6 14h12l-6 6z" />
    </svg>
    {t('nav.subscriptions')}
  </h1>

  {#if data.subscriptions.length > 0}
    <!-- Horizontale Leiste der abonnierten Kanäle -->
    <div class="mt-4">
      <HorizontalScroller>
        {#each data.subscriptions as sub (sub.id)}
          {#if sub.channel}
            <a
              href="/channel/@{sub.channel.handle}"
              class="flex w-20 shrink-0 flex-col items-center gap-1.5 text-center"
            >
              <LiveAvatar
                avatarUrl={sub.channel.avatarUrl}
                name={sub.channel.name}
                live={sub.channel.live}
                size="h-14 w-14"
                initialClass="text-lg"
              />
              <span class="w-full truncate text-xs font-medium">{sub.channel.name}</span>
            </a>
          {:else if sub.remote}
            {@const remote = sub.remote}
            <div
              class="group relative flex w-20 shrink-0 flex-col items-center gap-1.5 text-center"
            >
              <a
                href="/remote-channel/{remote.id}"
                class="flex w-full flex-col items-center gap-1.5"
              >
                <LiveAvatar
                  avatarUrl={remote.avatarUrl}
                  name={remote.name}
                  pill={false}
                  size="h-14 w-14"
                  initialClass="text-lg"
                />
                <span class="w-full truncate text-xs font-medium">{remote.name}</span>
                <span class="-mt-1 w-full truncate text-[10px] text-zinc-500">{remote.domain}</span>
              </a>
              <button
                type="button"
                onclick={() => removeRemote(remote)}
                aria-label={t('feed.unsubscribeName', { name: remote.name })}
                title={t('feed.unsubscribe')}
                class="bg-surface-3 hover:bg-line absolute -top-1 right-1 flex h-5 w-5 items-center justify-center rounded-full text-zinc-300 opacity-0 shadow transition-opacity group-hover:opacity-100 focus-visible:opacity-100 hover:text-zinc-100"
              >
                <svg
                  class="h-3 w-3"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.5"
                >
                  <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
                </svg>
              </button>
            </div>
          {/if}
        {/each}
      </HorizontalScroller>
    </div>
  {/if}

  <!-- Remote-Kanal hinzufügen -->
  <form onsubmit={addRemote} class="mt-4 flex max-w-md gap-2">
    <input
      type="text"
      bind:value={remoteHandle}
      placeholder="name@domain.tld"
      aria-label={t('feed.addRemoteChannel')}
      class="border-line bg-surface-2 focus:border-accent w-full rounded-full border px-4 py-2 text-sm outline-none"
    />
    <button
      type="submit"
      disabled={adding || remoteHandle.trim() === ''}
      class="bg-accent hover:bg-accent-hover shrink-0 rounded-full px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
    >
      {adding ? t('feed.searching') : t('feed.subscribe')}
    </button>
  </form>
  <p class="mt-1.5 text-xs text-zinc-500">
    {t('feed.remoteHint')}
  </p>

  <!-- Shorts abonnierter Kanäle — lokale UND föderierte gemischt (Hochformat),
       getrennt vom Video-Feed; lokale öffnen die Shorts-Ansicht, föderierte /remote -->
  {#if mixedShorts.length > 0}
    <section class="mt-8">
      <h2 class="mb-3 flex items-center gap-2 text-lg font-bold">
        <svg class="text-accent-text h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
          <path d="M13 2 4.5 13.5h5L8 22l10.5-11.5h-5z" />
        </svg>
        {t('feed.shortsFromSubs')}
      </h2>
      <HorizontalScroller fit>
        {#each mixedShorts as entry ((entry.remote ? 'r-' : 'l-') + entry.video.id)}
          <div>
            {#if entry.remote}
              <RemoteShortCard video={entry.video} fluid />
            {:else}
              <ShortCard video={entry.video} fluid />
            {/if}
          </div>
        {/each}
      </HorizontalScroller>
    </section>
  {/if}

  <!-- Feed -->
  <div class="mt-8">
    {#if data.subscriptions.some((s) => s.remote)}
      <div class="mb-4 flex items-center justify-between">
        <h2 class="text-sm font-semibold text-zinc-400">{t('feed.latestVideos')}</h2>
        <button
          type="button"
          onclick={refreshFeed}
          disabled={refreshing}
          class="border-line hover:bg-surface-2 flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
        >
          <svg
            class="h-3.5 w-3.5 {refreshing ? 'animate-spin' : ''}"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d="M4 4v5h5M20 20v-5h-5M20 9a8 8 0 0 0-14.9-2M4 15a8 8 0 0 0 14.9 2"
            />
          </svg>
          {refreshing ? t('feed.refreshing') : t('feed.refresh')}
        </button>
      </div>
    {/if}
    {#if data.feed.length === 0}
      <div class="py-16 text-center">
        <p class="font-medium">{t('feed.noSubs')}</p>
        <p class="mt-1 text-sm text-zinc-500">
          {t('feed.noSubsHint')}
        </p>
      </div>
    {:else}
      <div
        in:fade={{ duration: 150 }}
        class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
      >
        {#each gridFeed as item ((item.remote ? 'r-' : 'l-') + item.video.id)}
          {#if item.remote}
            <RemoteVideoCard video={item.video} />
          {:else}
            <VideoCard video={item.video} />
          {/if}
        {/each}
      </div>
    {/if}
  </div>
{/if}
