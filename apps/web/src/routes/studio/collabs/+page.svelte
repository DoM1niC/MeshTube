<script lang="ts">
  import { untrack } from 'svelte';
  import { apiFetch } from '#lib/api.ts';
  import type { CollabInvite, LiveCollabInvite } from '@meshtube/shared';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import { toast } from '#lib/ui.svelte.ts';
  import { thumbUrl } from '#lib/thumbs.ts';

  let { data } = $props();

  let invites = $state<CollabInvite[]>(untrack(() => [...data.invites]));
  let liveInvites = $state<LiveCollabInvite[]>(untrack(() => [...data.liveInvites]));
  let busy = $state<string | null>(null);

  async function respond(invite: CollabInvite, accept: boolean) {
    const key = `${invite.videoId}:${invite.invitedChannel.id}`;
    if (busy) return;
    busy = key;
    const res = await apiFetch(
      `/api/v1/videos/${invite.videoId}/collaborators/${invite.invitedChannel.id}/respond`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accept }),
      },
    ).catch(() => null);
    busy = null;
    if (res?.ok) {
      invites = invites.filter((i) => `${i.videoId}:${i.invitedChannel.id}` !== key);
      toast(accept ? t('studio.collabAccepted') : t('studio.collabDeclined'), 'success');
    } else {
      const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('studio.actionFailed'), 'error');
    }
  }

  async function respondLive(invite: LiveCollabInvite, accept: boolean) {
    const key = `live:${invite.streamId}:${invite.invitedChannel.id}`;
    if (busy) return;
    busy = key;
    const res = await apiFetch(`/api/v1/live/collab-invites/${invite.streamId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId: invite.invitedChannel.id, accept }),
    }).catch(() => null);
    busy = null;
    if (res?.ok) {
      liveInvites = liveInvites.filter((i) => `live:${i.streamId}:${i.invitedChannel.id}` !== key);
      toast(accept ? t('studio.collabAccepted') : t('studio.collabDeclined'), 'success');
    } else {
      const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('studio.actionFailed'), 'error');
    }
  }
</script>

<svelte:head>
  <title>{pageTitle(t('studio.collabsPageTitle'))}</title>
</svelte:head>

<div class="mx-auto max-w-3xl">
  <a href="/studio" class="mb-4 inline-block text-sm text-zinc-400 hover:underline">← Studio</a>
  <h1 class="mb-2 text-2xl font-bold">{t('studio.collabInvitesHeading')}</h1>
  <p class="mb-6 text-sm text-zinc-400">
    {t('studio.collabIntro')}
  </p>

  {#if invites.length === 0 && liveInvites.length === 0}
    <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
      <p class="mb-1 font-medium">{t('studio.noOpenInvites')}</p>
      <p class="text-sm">{t('studio.invitesAppearHere')}</p>
    </div>
  {:else}
    <div class="space-y-3">
      <!-- Live-Einladungen zuerst: Ein Stream ist flüchtig, eine Video-Collab
           kann warten. -->
      {#each liveInvites as invite (invite.streamId + ':' + invite.invitedChannel.id)}
        <div class="border-line bg-surface-2 flex items-center gap-4 rounded-xl border p-3">
          <div
            class="flex aspect-video w-32 shrink-0 items-center justify-center rounded-lg bg-red-600/15"
          >
            <span
              class="flex items-center gap-1.5 rounded-md bg-red-600 px-2 py-0.5 text-[11px] font-bold tracking-wide text-white uppercase"
            >
              <span class="h-1.5 w-1.5 rounded-full bg-white"></span>
              {t('nav.live')}
            </span>
          </div>
          <div class="min-w-0 flex-1">
            <a
              href="/live/@{invite.ownerChannel.handle}"
              class="line-clamp-2 text-sm leading-snug font-semibold hover:underline"
            >
              {invite.streamTitle}
            </a>
            <p class="mt-1 text-xs text-zinc-400">
              <span class="font-medium text-zinc-300">{invite.ownerChannel.name}</span>
              {t('studio.liveCollabInviteMiddle')}
              <span class="font-medium text-zinc-300">{invite.invitedChannel.name}</span>
            </p>
          </div>
          <div class="flex shrink-0 flex-col gap-2 sm:flex-row">
            <button
              onclick={() => respondLive(invite, true)}
              disabled={busy !== null}
              class="bg-accent hover:bg-accent-hover rounded-full px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {t('studio.accept')}
            </button>
            <button
              onclick={() => respondLive(invite, false)}
              disabled={busy !== null}
              class="bg-surface-3 hover:bg-line rounded-full px-4 py-1.5 text-sm font-medium disabled:opacity-50"
            >
              {t('studio.decline')}
            </button>
          </div>
        </div>
      {/each}

      {#each invites as invite (invite.videoId + ':' + invite.invitedChannel.id)}
        <div class="border-line bg-surface-2 flex items-center gap-4 rounded-xl border p-3">
          <div class="bg-surface-3 aspect-video w-32 shrink-0 overflow-hidden rounded-lg">
            {#if invite.thumbnailUrl}
              <img
                src={thumbUrl(invite.thumbnailUrl)}
                alt={invite.videoTitle}
                class="h-full w-full object-cover"
              />
            {/if}
          </div>
          <div class="min-w-0 flex-1">
            <a
              href="/watch/{invite.videoId}"
              class="line-clamp-2 text-sm leading-snug font-semibold hover:underline"
            >
              {invite.videoTitle}
            </a>
            <p class="mt-1 text-xs text-zinc-400">
              <span class="font-medium text-zinc-300">{invite.ownerChannel.name}</span>
              {t('studio.collabInviteTextMiddle')}
              <span class="font-medium text-zinc-300">{invite.invitedChannel.name}</span>
              {t('studio.collabInviteTextEnd')}
            </p>
          </div>
          <div class="flex shrink-0 flex-col gap-2 sm:flex-row">
            <button
              onclick={() => respond(invite, true)}
              disabled={busy !== null}
              class="bg-accent hover:bg-accent-hover rounded-full px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {t('studio.accept')}
            </button>
            <button
              onclick={() => respond(invite, false)}
              disabled={busy !== null}
              class="bg-surface-3 hover:bg-line rounded-full px-4 py-1.5 text-sm font-medium disabled:opacity-50"
            >
              {t('studio.decline')}
            </button>
          </div>
        </div>
      {/each}
    </div>
  {/if}
</div>
