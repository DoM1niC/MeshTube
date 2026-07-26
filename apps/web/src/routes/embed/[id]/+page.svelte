<script lang="ts">
  import { resolveUrl } from '$lib/api';
  import Player from '$lib/components/Player.svelte';
  import { t } from '$lib/i18n/index.svelte';
  import { instanceName } from '$lib/instance.svelte';

  let { data } = $props();

  const poster = $derived(data.video.thumbnailUrl ? resolveUrl(data.video.thumbnailUrl) : null);
  // Einbetten ist eine ÖFFENTLICHE Fläche: nur wirklich öffentliche Inhalte
  // zeigen. Unbefugte bekommen ohnehin schon 404 vom API — aber für Berechtigte
  // (Inhaber, Kreis-Mitglieder, Admins) darf das Embed trotzdem nicht rendern,
  // sonst landet nicht-öffentliches Material sichtbar auf fremden Seiten.
  const isPublic = $derived(
    data.video.visibility === 'public' && data.video.channel.audience === 'public',
  );
  const embeddable = $derived(isPublic && data.video.status === 'ready' && !!data.video.hlsUrl);
</script>

<svelte:head>
  <title>{data.video.title} — {instanceName()}</title>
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
      fill
      compact={data.video.isShort}
      mediaSession={!data.video.isShort}
    />
  {:else}
    <div class="flex h-full w-full items-center justify-center px-4 text-center text-sm text-zinc-400">
      {t('embed.unavailable')}
    </div>
  {/if}
</div>
