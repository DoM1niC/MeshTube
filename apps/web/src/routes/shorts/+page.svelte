<script lang="ts">
  import { onMount } from 'svelte';
  import type { PublicVideo } from '@meshtube/shared';
  import { goto } from '$app/navigation';
  import ShortPlayer from '$lib/components/ShortPlayer.svelte';
  import { formatViews } from '$lib/format';
  import { toast } from '$lib/ui.svelte';

  let { data } = $props();

  let items = $state<PublicVideo[]>([...data.items]);
  let nextCursor = $state(data.nextCursor);
  let activeIndex = $state(0);
  let feedMuted = $state(true);
  let loadingMore = $state(false);
  let containerEl: HTMLDivElement | undefined = $state();
  let sectionEls: HTMLElement[] = [];

  // View-Zählung pro Short (einmalig, nach 10 s Sichtbarkeit/Wiedergabe)
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- reine Buchhaltung, kein UI-State
  const viewSent = new Set<string>();
  let viewTimer: ReturnType<typeof setTimeout> | null = null;

  function armViewTimer(videoId: string) {
    if (viewTimer) clearTimeout(viewTimer);
    if (viewSent.has(videoId)) return;
    viewTimer = setTimeout(() => {
      viewSent.add(videoId);
      void fetch(`/api/v1/videos/${videoId}/view`, { method: 'POST' }).catch(() => {});
    }, 10_000);
  }

  $effect(() => {
    const video = items[activeIndex];
    if (video) armViewTimer(video.id);
    return () => {
      if (viewTimer) clearTimeout(viewTimer);
    };
  });

  // Nachladen, wenn das Ende naht
  $effect(() => {
    if (activeIndex < items.length - 3 || !nextCursor || loadingMore) return;
    loadingMore = true;
    void (async () => {
      try {
        const res = await fetch(`/api/v1/videos/feed?type=short&limit=24&cursor=${nextCursor}`);
        if (res.ok) {
          const body = (await res.json()) as { items: PublicVideo[]; nextCursor: number | null };
          const known = new Set(items.map((v) => v.id));
          items = [...items, ...body.items.filter((v) => !known.has(v.id))];
          nextCursor = body.nextCursor;
        }
      } finally {
        loadingMore = false;
      }
    })();
  });

  function scrollToIndex(index: number) {
    const clamped = Math.min(items.length - 1, Math.max(0, index));
    sectionEls[clamped]?.scrollIntoView({ behavior: 'smooth' });
  }

  // ── Like + Teilen ──────────────────────────────────────────────────
  // eigene Reaktion pro Short (lazy geladen, sobald das Short aktiv wird)
  let myReactions = $state<Record<string, 'like' | 'dislike' | null>>({});

  $effect(() => {
    const video = items[activeIndex];
    if (!video || !data.loggedIn || video.id in myReactions) return;
    const id = video.id;
    void fetch(`/api/v1/videos/${id}/reaction`)
      .then((res) =>
        res.ok ? (res.json() as Promise<{ myReaction: 'like' | 'dislike' | null }>) : null,
      )
      .then((body) => {
        if (body) myReactions[id] = body.myReaction;
      })
      .catch(() => {});
  });

  async function toggleLike(index: number) {
    if (!data.loggedIn) {
      await goto('/login');
      return;
    }
    const video = items[index];
    if (!video) return;
    const res = await fetch(`/api/v1/videos/${video.id}/reaction`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'like' }),
    });
    if (res.ok) {
      const body = (await res.json()) as { likes: number; myReaction: 'like' | null };
      items[index] = { ...video, likes: body.likes };
      myReactions[video.id] = body.myReaction;
    }
  }

  async function share(video: (typeof items)[number]) {
    const url = `${location.origin}/shorts?start=${video.id}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: video.title, url });
        return;
      } catch {
        /* abgebrochen → Fallback unten */
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast('Link kopiert.', 'success');
    } catch {
      toast('Teilen fehlgeschlagen.', 'error');
    }
  }

  // Pfeiltasten (und Bild auf/ab) wechseln zwischen Shorts
  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'ArrowDown' || event.key === 'PageDown') {
      event.preventDefault();
      scrollToIndex(activeIndex + 1);
    } else if (event.key === 'ArrowUp' || event.key === 'PageUp') {
      event.preventDefault();
      scrollToIndex(activeIndex - 1);
    }
  }

  onMount(() => {
    // Beim Deep-Link zum Start-Short springen
    if (data.startId) {
      const index = items.findIndex((v) => v.id === data.startId);
      if (index > 0) sectionEls[index]?.scrollIntoView({ behavior: 'instant' });
    }

    // Sichtbares Short bestimmen (Snap-Scrolling)
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const index = sectionEls.indexOf(entry.target as HTMLElement);
            if (index >= 0) activeIndex = index;
          }
        }
      },
      { root: containerEl, threshold: 0.6 },
    );
    for (const el of sectionEls) if (el) observer.observe(el);
    // Neu hinzugeladene Sections nachträglich beobachten
    const mutation = new MutationObserver(() => {
      for (const el of sectionEls) if (el) observer.observe(el);
    });
    if (containerEl) mutation.observe(containerEl, { childList: true });

    return () => {
      observer.disconnect();
      mutation.disconnect();
    };
  });
</script>

<svelte:head>
  <title>Shorts — MeshTube</title>
</svelte:head>

<svelte:window onkeydown={onKeydown} />

{#if items.length === 0}
  <div class="py-24 text-center text-zinc-400">
    <p class="mb-2 font-medium">Noch keine Shorts</p>
    <p class="text-sm">
      Hochformat-Videos bis 3 Minuten landen automatisch hier —
      <a href="/upload" class="text-accent underline">jetzt hochladen</a>.
    </p>
  </div>
{:else}
  <div
    bind:this={containerEl}
    class="theme-dark bg-surface -m-4 h-[calc(100dvh-3.5rem)] snap-y snap-mandatory overflow-y-auto scroll-smooth sm:-m-6 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
  >
    {#each items as video, index (video.id)}
      <section
        bind:this={sectionEls[index]}
        class="relative flex h-full snap-start items-center justify-center py-3"
      >
        <div class="relative h-full max-h-[860px]">
          {#if Math.abs(index - activeIndex) <= 1}
            <ShortPlayer
              src={video.hlsUrl!}
              poster={video.thumbnailUrl}
              active={index === activeIndex}
              fillHeight
              bind:muted={feedMuted}
            />
          {:else}
            <div class="bg-surface-3 mx-auto aspect-[9/16] h-full rounded-2xl">
              {#if video.thumbnailUrl}
                <img
                  src={video.thumbnailUrl}
                  alt={video.title}
                  class="h-full w-full rounded-2xl object-cover"
                />
              {/if}
            </div>
          {/if}

          <!-- Info-Overlay unten links -->
          <div class="pointer-events-none absolute right-3 bottom-6 left-3">
            <div class="pointer-events-auto max-w-[80%]">
              <a href="/channel/@{video.channel.handle}" class="mb-1.5 flex items-center gap-2">
                <span class="h-8 w-8 shrink-0 overflow-hidden rounded-full">
                  {#if video.channel.avatarUrl}
                    <img
                      src={video.channel.avatarUrl}
                      alt={video.channel.name}
                      class="h-full w-full object-cover"
                    />
                  {:else}
                    <span
                      class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-xs font-bold text-white"
                    >
                      {video.channel.name.slice(0, 1).toUpperCase()}
                    </span>
                  {/if}
                </span>
                <span class="text-sm font-semibold text-white drop-shadow">
                  @{video.channel.handle}
                </span>
              </a>
              <p class="line-clamp-2 text-sm text-white drop-shadow">{video.title}</p>
            </div>
          </div>
        </div>

        <!-- Aktionsleiste rechts (YT-Shorts-Stil) -->
        <div class="ml-3 flex flex-col items-center gap-4 self-end pb-6">
          <!-- Like -->
          <div class="flex flex-col items-center gap-1">
            <button
              onclick={() => toggleLike(index)}
              class="flex h-11 w-11 items-center justify-center rounded-full transition-colors {myReactions[
                video.id
              ] === 'like'
                ? 'bg-accent text-white'
                : 'bg-surface-3 hover:bg-line'}"
              aria-label="Gefällt mir"
            >
              <svg
                class="h-5 w-5"
                viewBox="0 0 24 24"
                fill={myReactions[video.id] === 'like' ? 'currentColor' : 'none'}
                stroke="currentColor"
                stroke-width="1.8"
              >
                <path
                  stroke-linejoin="round"
                  d="M7 11v9H4a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3zm0 0 4-7a2.4 2.4 0 0 1 2.5 2.4V10h5.2a2 2 0 0 1 2 2.4l-1.2 6a2 2 0 0 1-2 1.6H7"
                />
              </svg>
            </button>
            <span class="text-xs font-medium">
              {video.likes > 0 ? formatViews(video.likes) : 'Gefällt mir'}
            </span>
          </div>

          <!-- Kommentare -->
          <div class="flex flex-col items-center gap-1">
            <a
              href="/watch/{video.id}#kommentare"
              class="bg-surface-3 hover:bg-line flex h-11 w-11 items-center justify-center rounded-full transition-colors"
              aria-label="Kommentare"
            >
              <svg
                class="h-5 w-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
              >
                <path stroke-linejoin="round" d="M21 12a8 8 0 0 1-8 8H4l2.5-2.9A8 8 0 1 1 21 12z" />
              </svg>
            </a>
            <span class="text-xs font-medium">
              {video.commentsCount > 0 ? formatViews(video.commentsCount) : 'Kommentare'}
            </span>
          </div>

          <!-- Teilen -->
          <div class="flex flex-col items-center gap-1">
            <button
              onclick={() => share(video)}
              class="bg-surface-3 hover:bg-line flex h-11 w-11 items-center justify-center rounded-full transition-colors"
              aria-label="Teilen"
            >
              <svg class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                <path
                  d="M13.5 9.2V5.4a.7.7 0 0 1 1.2-.5l6.6 6.3a.7.7 0 0 1 0 1l-6.6 6.4a.7.7 0 0 1-1.2-.5v-3.9c-4.5 0-7.6 1.4-10 4.5.8-4.8 3.9-9.1 10-9.5z"
                />
              </svg>
            </button>
            <span class="text-xs font-medium">Teilen</span>
          </div>
        </div>
      </section>
    {/each}
  </div>
{/if}
