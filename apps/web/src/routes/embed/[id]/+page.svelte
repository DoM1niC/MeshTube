<script lang="ts">
  import { resolveUrl } from '$lib/api';
  import Player from '$lib/components/Player.svelte';
  import { t } from '$lib/i18n/index.svelte';

  let { data } = $props();

  const poster = $derived(data.video.thumbnailUrl ? resolveUrl(data.video.thumbnailUrl) : null);
  const embeddable = $derived(data.video.status === 'ready' && !!data.video.hlsUrl);
</script>

<svelte:head>
  <title>{data.video.title} — MeshTube</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<!-- Chromeless: der Layout-Zweig blendet Topbar/Sidebar aus, hier nur der Player -->
<div class="fixed inset-0 bg-black">
  {#if embeddable}
    <Player
      src={resolveUrl(data.video.hlsUrl!)}
      {poster}
      title={data.video.title}
      channelName={data.video.channel.name}
      channelHandle={data.video.channel.handle}
      artworkUrl={poster}
      resumeKey={data.video.id}
      portrait={data.video.isShort}
      showTheaterButton={false}
    />
  {:else}
    <div class="flex h-full w-full items-center justify-center px-4 text-center text-sm text-zinc-400">
      {t('embed.unavailable')}
    </div>
  {/if}
</div>
