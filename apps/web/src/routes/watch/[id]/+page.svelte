<script lang="ts">
  import { fade } from 'svelte/transition';
  import Player from '$lib/components/Player.svelte';
  import ShortPlayer from '$lib/components/ShortPlayer.svelte';
  import SubscribeButton from '$lib/components/SubscribeButton.svelte';
  import {
    formatDuration,
    formatExactDateTime,
    formatRelativeTime,
    formatViews,
  } from '$lib/format';
  import { tooltip } from '$lib/tooltip';

  let { data } = $props();

  let descriptionExpanded = $state(false);
  let theater = $state(false);

  const ogDescription = $derived(
    data.video.description ? data.video.description.slice(0, 160) : data.video.title,
  );

  // View-Zählung: nach dem ersten 'play' 10 s warten, dann genau einmal melden
  let viewTimer: ReturnType<typeof setTimeout> | null = null;
  let viewSent = false;

  function handleFirstPlay() {
    if (viewSent || viewTimer !== null) return;
    const id = data.video.id;
    viewTimer = setTimeout(() => {
      viewSent = true;
      void fetch(`/api/v1/videos/${id}/view`, { method: 'POST' }).catch(() => {});
    }, 10_000);
  }

  // Bei Videowechsel (Navigation auf derselben Route) und beim Unmount aufräumen
  $effect(() => {
    void data.video.id;
    return () => {
      if (viewTimer !== null) clearTimeout(viewTimer);
      viewTimer = null;
      viewSent = false;
      descriptionExpanded = false;
    };
  });
</script>

<svelte:head>
  <title>{data.video.title} — MeshTube</title>
  <meta property="og:title" content={data.video.title} />
  <meta property="og:description" content={ogDescription} />
  <meta property="og:type" content="video.other" />
  {#if data.video.thumbnailUrl}
    <meta property="og:image" content={data.video.thumbnailUrl} />
  {/if}
  <meta name="twitter:card" content="summary_large_image" />
</svelte:head>

<div class="mx-auto flex max-w-7xl flex-col gap-6 {theater ? '' : 'lg:flex-row'}">
  <div
    class="min-w-0 flex-1 transition-[max-width,width] duration-300 motion-reduce:transition-none"
  >
    {#key data.video.id}
      {#if data.video.status === 'ready' && data.video.hlsUrl && data.video.isShort}
        <!-- Shorts: minimalistischer Player (Tap = Pause, Zeitstrahl, Loop) -->
        <ShortPlayer
          src={data.video.hlsUrl}
          poster={data.video.thumbnailUrl}
          onFirstPlay={handleFirstPlay}
        />
      {:else if data.video.status === 'ready' && data.video.hlsUrl}
        <Player
          src={data.video.hlsUrl}
          poster={data.video.thumbnailUrl}
          resumeKey={data.video.id}
          onFirstPlay={handleFirstPlay}
          bind:theater
        />
      {:else}
        <div class="bg-surface-3 aspect-video overflow-hidden rounded-2xl">
          <div class="flex h-full items-center justify-center text-center">
            <div>
              <p class="mb-1 font-medium">Video wird verarbeitet …</p>
              <p class="text-sm text-zinc-500">Status: {data.video.status}</p>
            </div>
          </div>
        </div>
      {/if}
    {/key}

    <h1 class="mt-4 text-xl font-bold">{data.video.title}</h1>
    <p class="mt-1 text-sm text-zinc-400">
      {data.video.views === 0 ? 'Keine Aufrufe' : `${formatViews(data.video.views)} Aufrufe`}
      ·
      <span use:tooltip={formatExactDateTime(data.video.publishedAt ?? data.video.createdAt)}>
        {formatRelativeTime(data.video.publishedAt ?? data.video.createdAt)}
      </span>
    </p>

    <div class="mt-3 flex items-center gap-3">
      <a href="/channel/@{data.video.channel.handle}" class="flex items-center gap-3">
        <div class="h-10 w-10 overflow-hidden rounded-full">
          {#if data.video.channel.avatarUrl}
            <img
              src={data.video.channel.avatarUrl}
              alt={data.video.channel.name}
              class="h-full w-full object-cover"
            />
          {:else}
            <div
              class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 font-bold text-white"
            >
              {data.video.channel.name.slice(0, 1).toUpperCase()}
            </div>
          {/if}
        </div>
        <div>
          <p class="text-sm font-semibold">{data.video.channel.name}</p>
          <p class="text-xs text-zinc-400">@{data.video.channel.handle}</p>
        </div>
      </a>
      {#key data.video.channel.id}
        <SubscribeButton channelId={data.video.channel.id} loggedIn={data.user !== null} small />
      {/key}
    </div>

    <div class="border-line bg-surface-2 mt-4 rounded-xl border p-4 text-sm">
      {#if data.video.description}
        <p class="whitespace-pre-wrap {descriptionExpanded ? '' : 'line-clamp-3'}">
          {data.video.description}
        </p>
        {#if data.video.description.length > 200}
          <button
            onclick={() => (descriptionExpanded = !descriptionExpanded)}
            class="mt-2 text-xs font-semibold text-zinc-400 hover:text-zinc-100"
          >
            {descriptionExpanded ? 'Weniger anzeigen' : 'Mehr anzeigen'}
          </button>
        {/if}
      {:else}
        <p class="text-zinc-500">Keine Beschreibung.</p>
      {/if}
      {#if data.video.tags.length > 0}
        <div class="mt-3 flex flex-wrap gap-1.5">
          {#each data.video.tags as tag (tag)}
            <a
              href="/tag/{encodeURIComponent(tag)}"
              class="bg-surface-3 hover:bg-line rounded-full px-2.5 py-0.5 text-xs text-zinc-300 transition-colors"
            >
              #{tag}
            </a>
          {/each}
        </div>
      {/if}
    </div>
  </div>

  <aside
    class="shrink-0 transition-all duration-300 motion-reduce:transition-none {theater
      ? 'w-full'
      : 'lg:w-96'}"
  >
    <h2 class="mb-3 text-base font-bold">Weitere Videos</h2>
    {#if data.related.length === 0}
      <p class="text-sm text-zinc-500">Keine weiteren Videos.</p>
    {:else}
      {#key theater}
        <div
          in:fade={{ duration: 200 }}
          class={theater ? 'grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3' : 'space-y-3'}
        >
          {#each data.related as video (video.id)}
            <a href="/watch/{video.id}" class="group flex gap-3">
              <div
                class="bg-surface-3 relative aspect-video w-40 shrink-0 overflow-hidden rounded-lg"
              >
                {#if video.thumbnailUrl}
                  <img
                    src={video.thumbnailUrl}
                    alt={video.title}
                    loading="lazy"
                    class="h-full w-full object-cover transition-transform group-hover:scale-105"
                  />
                {:else}
                  <div
                    class="from-surface-3 to-surface-2 flex h-full w-full items-center justify-center bg-gradient-to-br"
                  >
                    <svg class="h-6 w-6 text-zinc-600" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M8 5.5v13l11-6.5z" />
                    </svg>
                  </div>
                {/if}
                {#if video.durationSeconds !== null}
                  <span
                    class="absolute right-1 bottom-1 rounded bg-black/80 px-1 py-0.5 text-[10px] font-medium text-white"
                  >
                    {formatDuration(video.durationSeconds)}
                  </span>
                {/if}
              </div>
              <div class="min-w-0">
                <h3 class="line-clamp-2 text-sm leading-snug font-semibold">{video.title}</h3>
                <p class="mt-0.5 text-xs text-zinc-400">{video.channel.name}</p>
                <p class="text-xs text-zinc-500">
                  {video.views === 0 ? 'Keine Aufrufe' : `${formatViews(video.views)} Aufrufe`}
                  · {formatRelativeTime(video.publishedAt ?? video.createdAt)}
                </p>
              </div>
            </a>
          {/each}
        </div>
      {/key}
    {/if}
  </aside>
</div>
