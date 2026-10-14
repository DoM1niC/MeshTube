<script lang="ts">
  // Einladungsseite (/party/<code>): „X lädt dich zur Watch Party ein" —
  // Beitreten führt direkt auf die Seite des aktuellen Party-Videos (lokal:
  // /watch, föderiert wie PeerTube: /remote).
  import { goto } from '$app/navigation';
  import { resolveUrl } from '#lib/api.ts';
  import { formatDuration } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import { joinParty, partyVideoPath } from '#lib/party/party.svelte.ts';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import LoginPrompt from '#lib/components/LoginPrompt.svelte';
  import PartyIcon from '#lib/components/PartyIcon.svelte';
  import { thumbSrcset } from '#lib/thumbs.ts';

  let { data } = $props();

  let joining = $state(false);

  async function join() {
    if (joining) return;
    joining = true;
    const info = await joinParty(data.code);
    joining = false;
    if (info) await goto(partyVideoPath(info.playback));
  }
</script>

<svelte:head>
  <title>{pageTitle(t('party.title'))}</title>
  <meta name="robots" content="noindex" />
</svelte:head>

{#if data.problem === 'login'}
  <LoginPrompt
    title={t('party.title')}
    message={t('party.loginToJoin')}
    next={`/party/${data.code}`}
  />
{:else if !data.preview}
  <div class="flex min-h-[50vh] flex-col items-center justify-center px-4 text-center">
    <div
      class="bg-surface-2 border-line mb-5 flex h-16 w-16 items-center justify-center rounded-2xl border"
    >
      <PartyIcon class="h-7 w-7 text-zinc-400" />
    </div>
    <h1 class="mb-2 text-xl font-bold">{t('party.title')}</h1>
    <p class="mb-6 max-w-sm text-sm text-zinc-400">{t('party.invalid')}</p>
    <a
      href="/"
      class="bg-surface-3 hover:bg-line rounded-full px-6 py-2.5 text-sm font-semibold transition-colors"
    >
      {t('nav.home')}
    </a>
  </div>
{:else}
  {@const preview = data.preview}
  <div class="mx-auto flex min-h-[60vh] max-w-lg flex-col justify-center py-6">
    <div class="border-line bg-surface-2/40 overflow-hidden rounded-2xl border">
      {#if preview.video}
        <div class="bg-surface-3 relative aspect-video">
          {#if preview.video.thumbnailUrl}
            <img
              src={resolveUrl(preview.video.thumbnailUrl)}
              srcset={thumbSrcset(preview.video.thumbnailUrl)}
              sizes="(min-width: 560px) 512px, 100vw"
              alt=""
              class="h-full w-full object-cover"
              decoding="async"
            />
          {/if}
          {#if preview.video.durationSeconds}
            <span
              class="absolute right-2 bottom-2 rounded bg-black/75 px-1.5 py-0.5 text-xs font-medium text-white"
            >
              {formatDuration(preview.video.durationSeconds)}
            </span>
          {/if}
        </div>
      {/if}
      <div class="p-5">
        <div class="mb-4 flex items-center gap-3">
          <LiveAvatar
            avatarUrl={preview.host.avatarUrl}
            name={preview.host.name}
            size="h-10 w-10"
            initialClass="text-sm"
            pill={false}
          />
          <div class="min-w-0">
            <h1 class="text-lg leading-snug font-bold">
              {t('party.inviteHeading', { name: preview.host.name })}
            </h1>
            <p class="flex items-center gap-1.5 text-xs text-zinc-400">
              <PartyIcon class="text-accent-text h-4 w-4" />
              {t('party.onlineCount', { n: preview.onlineCount })}
            </p>
          </div>
        </div>
        {#if preview.video}
          <p class="mb-1 line-clamp-2 font-semibold">{preview.video.title}</p>
          <p class="mb-4 text-sm text-zinc-400">{preview.video.channelName}</p>
        {:else}
          <p class="mb-4 text-sm text-amber-500">{t('party.videoHidden')}</p>
        {/if}
        <p class="mb-5 text-sm text-zinc-400">{t('party.inviteIntro')}</p>
        <button
          type="button"
          onclick={join}
          disabled={joining}
          class="bg-accent hover:bg-accent-hover w-full rounded-full px-6 py-2.5 text-sm font-semibold text-white transition active:scale-[0.99] disabled:opacity-60"
        >
          {preview.joined ? t('party.openParty') : t('party.join')}
        </button>
      </div>
    </div>
  </div>
{/if}
