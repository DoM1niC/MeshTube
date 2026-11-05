<script lang="ts">
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import Player from '#lib/components/Player.svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';

  let { data } = $props();

  // Aufruf zählen — wie auf der Watch-Seite: nach dem ersten 'play' 10 s warten,
  // dann genau einmal melden. Fehlte hier komplett, weshalb eingebettete Videos
  // UND Shorts (auch der Player, den Mastodon per oEmbed einblendet) nie einen
  // Aufruf gezählt haben. Im Fremd-iframe fährt der Ping anonym: Das
  // Session-Cookie ist SameSite-gebunden und reist nicht mit — der Server
  // dedupliziert dann über IP + User-Agent.
  let viewTimer: ReturnType<typeof setTimeout> | null = null;
  let viewSent = false;

  function handleFirstPlay() {
    if (viewSent || viewTimer !== null) return;
    const id = data.video.id;
    viewTimer = setTimeout(() => {
      viewSent = true;
      void apiFetch(`/api/v1/videos/${id}/view`, { method: 'POST' }).catch(() => {});
    }, 10_000);
  }

  $effect(() => {
    void data.video.id;
    return () => {
      if (viewTimer !== null) clearTimeout(viewTimer);
      viewTimer = null;
      viewSent = false;
    };
  });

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
      storyboard={data.video.storyboard
        ? { ...data.video.storyboard, url: resolveUrl(data.video.storyboard.url) }
        : null}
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
      onFirstPlay={handleFirstPlay}
    />
  {:else}
    <div
      class="flex h-full w-full items-center justify-center px-4 text-center text-sm text-zinc-400"
    >
      {t('embed.unavailable')}
    </div>
  {/if}
</div>
