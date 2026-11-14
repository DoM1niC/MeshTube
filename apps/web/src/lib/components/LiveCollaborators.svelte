<script lang="ts">
  // Mit-Streamer eines Livestreams („gemeinsam mit …").
  //
  // Eingeladene Kanäle erscheinen erst NACH ihrer Zusage am Stream — sonst
  // könnte sich jeder Stream den Namen eines fremden Kanals anheften. Eigene
  // Kanäle sagen serverseitig automatisch zu.
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import HandlePicker from '#lib/components/HandlePicker.svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import { toast } from '#lib/ui.svelte.ts';
  import type { LiveCollaborator } from '@meshtube/shared';

  let { channelId }: { channelId: string } = $props();

  let collaborators = $state<LiveCollaborator[]>([]);
  let handle = $state('');
  let busy = $state(false);

  const invitedHandles = $derived(collaborators.map((c) => c.channel.handle));

  async function load() {
    // Läuft im Takt: offline nicht jede Runde als unbehandelter Fehler enden
    const res = await apiFetch(`/api/v1/live/studio/${channelId}/collaborators`).catch(() => null);
    if (res?.ok) collaborators = (await res.json()) as LiveCollaborator[];
  }

  /**
   * Die Zusage passiert auf einem ANDEREN Gerät — ohne Nachladen bliebe hier
   * dauerhaft „Wartet auf Zusage" stehen. Ein eigener Push-Kanal lohnt dafür
   * nicht: Die Studio-Seite pollt ihre Live-Statistik ohnehin im 3-s-Takt,
   * eine Einladung darf ruhig ein paar Sekunden brauchen. Im versteckten Tab
   * ruht der Takt; beim Zurückkehren wird sofort nachgesehen — das deckt den
   * häufigsten Fall (Zusage am Handy, zurück am Rechner) direkt ab.
   */
  const REFRESH_MS = 15000;
  $effect(() => {
    void channelId;
    void load();
    return pollWhileVisible(() => void load(), REFRESH_MS);
  });

  async function invite(event: SubmitEvent) {
    event.preventDefault();
    await send(handle);
  }

  async function send(raw: string) {
    const value = raw.trim().replace(/^@/, '');
    if (!value || busy) return;
    busy = true;
    try {
      const res = await apiFetch(`/api/v1/live/studio/${channelId}/collaborators`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle: value }),
      });
      if (res.ok) {
        collaborators = (await res.json()) as LiveCollaborator[];
        handle = '';
      } else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? t('chat.actionFailed'), 'error');
      }
    } catch {
      toast(t('chat.actionFailed'), 'error');
    } finally {
      busy = false;
    }
  }

  async function remove(collabChannelId: string) {
    const res = await apiFetch(
      `/api/v1/live/studio/${channelId}/collaborators/${collabChannelId}`,
      { method: 'DELETE' },
    ).catch(() => null);
    if (res?.ok) collaborators = collaborators.filter((c) => c.channel.id !== collabChannelId);
    else toast(t('chat.actionFailed'), 'error');
  }
</script>

<div class="space-y-3">
  <div>
    <p class="text-sm font-medium">{t('live.collaborators')}</p>
    <p class="mt-0.5 text-xs text-zinc-500">{t('live.collaboratorsHint')}</p>
  </div>

  <form onsubmit={invite} class="flex gap-2">
    <HandlePicker
      bind:value={handle}
      placeholder={t('live.collabInvite')}
      exclude={invitedHandles}
      onPick={(picked) => void send(picked)}
    />
    <button
      type="submit"
      disabled={!handle.trim() || busy}
      class="border-line hover:bg-surface-3 shrink-0 rounded-lg border px-4 py-2 text-sm font-medium disabled:opacity-40"
    >
      {t('chat.add')}
    </button>
  </form>

  {#if collaborators.length > 0}
    <ul class="space-y-1">
      {#each collaborators as collab (collab.channel.id)}
        <li class="border-line bg-surface-2/40 flex items-center gap-2 rounded-lg border px-3 py-2">
          {#if collab.channel.avatarUrl}
            <img
              src={resolveUrl(collab.channel.avatarUrl)}
              alt=""
              class="h-7 w-7 rounded-full object-cover"
            />
          {:else}
            <span
              class="from-accent flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br to-purple-600 text-xs font-bold text-white"
            >
              {collab.channel.name.slice(0, 1).toUpperCase()}
            </span>
          {/if}
          <span class="min-w-0 flex-1 truncate text-sm">{collab.channel.name}</span>
          {#if collab.status === 'pending'}
            <span
              class="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-400"
            >
              {t('live.collabPending')}
            </span>
          {/if}
          <button
            type="button"
            onclick={() => remove(collab.channel.id)}
            class="shrink-0 text-xs text-red-400 hover:underline"
          >
            {t('chat.remove')}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>
