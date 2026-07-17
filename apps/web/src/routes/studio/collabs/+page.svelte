<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import type { CollabInvite } from '@meshtube/shared';
  import { toast } from '$lib/ui.svelte';

  let { data } = $props();

  let invites = $state<CollabInvite[]>([...data.invites]);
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
    );
    busy = null;
    if (res.ok) {
      invites = invites.filter((i) => `${i.videoId}:${i.invitedChannel.id}` !== key);
      toast(accept ? 'Collab angenommen.' : 'Einladung abgelehnt.', 'success');
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Aktion fehlgeschlagen.', 'error');
    }
  }
</script>

<svelte:head>
  <title>Collab-Einladungen — MeshTube</title>
</svelte:head>

<div class="mx-auto max-w-3xl">
  <a href="/studio" class="mb-4 inline-block text-sm text-zinc-400 hover:underline">← Studio</a>
  <h1 class="mb-2 text-2xl font-bold">Collab-Einladungen</h1>
  <p class="mb-6 text-sm text-zinc-400">
    Wirst du als Mit-Produzent eingeladen, erscheint das Video nach dem Annehmen auch auf deinem
    Kanal, beide Namen stehen dran, und du erhältst Bearbeiter-Rechte am Video.
  </p>

  {#if invites.length === 0}
    <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
      <p class="mb-1 font-medium">Keine offenen Einladungen</p>
      <p class="text-sm">Einladungen anderer Kanäle erscheinen hier.</p>
    </div>
  {:else}
    <div class="space-y-3">
      {#each invites as invite (invite.videoId + ':' + invite.invitedChannel.id)}
        <div class="border-line bg-surface-2 flex items-center gap-4 rounded-xl border p-3">
          <div class="bg-surface-3 aspect-video w-32 shrink-0 overflow-hidden rounded-lg">
            {#if invite.thumbnailUrl}
              <img
                src={resolveUrl(invite.thumbnailUrl)}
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
              lädt deinen Kanal
              <span class="font-medium text-zinc-300">{invite.invitedChannel.name}</span> ein.
            </p>
          </div>
          <div class="flex shrink-0 flex-col gap-2 sm:flex-row">
            <button
              onclick={() => respond(invite, true)}
              disabled={busy !== null}
              class="bg-accent hover:bg-accent-hover rounded-full px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              Annehmen
            </button>
            <button
              onclick={() => respond(invite, false)}
              disabled={busy !== null}
              class="bg-surface-3 hover:bg-line rounded-full px-4 py-1.5 text-sm font-medium disabled:opacity-50"
            >
              Ablehnen
            </button>
          </div>
        </div>
      {/each}
    </div>
  {/if}
</div>
