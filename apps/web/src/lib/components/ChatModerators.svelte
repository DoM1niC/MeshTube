<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import type { ChatModerator, ChatRestrictionInfo } from '@meshtube/shared';
  import { toast } from '$lib/ui.svelte';

  let { channelId, streamId }: { channelId: string; streamId: string } = $props();

  let moderators = $state<ChatModerator[]>([]);
  let restrictions = $state<ChatRestrictionInfo[]>([]);
  let handle = $state('');
  let busy = $state(false);

  async function load() {
    const [modRes, resRes] = await Promise.all([
      apiFetch(`/api/v1/chat/channel/${channelId}/moderators`),
      apiFetch(`/api/v1/chat/${streamId}/restrictions`),
    ]);
    if (modRes.ok) moderators = (await modRes.json()) as ChatModerator[];
    if (resRes.ok) restrictions = (await resRes.json()) as ChatRestrictionInfo[];
  }

  $effect(() => {
    void load();
  });

  async function addMod(event: SubmitEvent) {
    event.preventDefault();
    const h = handle.trim().replace(/^@/, '');
    if (!h) return;
    busy = true;
    const res = await apiFetch(`/api/v1/chat/channel/${channelId}/moderators`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: h }),
    });
    busy = false;
    if (res.ok) {
      handle = '';
      toast('Moderator hinzugefügt.', 'success');
      await load();
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Konnte nicht hinzugefügt werden.', 'error');
    }
  }

  async function removeMod(userId: string) {
    const res = await apiFetch(`/api/v1/chat/channel/${channelId}/moderators/${userId}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      toast('Moderator entfernt.', 'success');
      await load();
    } else toast('Entfernen fehlgeschlagen.', 'error');
  }

  async function unban(userId: string) {
    const res = await apiFetch(`/api/v1/chat/${streamId}/mod/unban`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId }),
    });
    if (res.ok) {
      toast('Sperre aufgehoben.', 'success');
      await load();
    } else toast('Aktion fehlgeschlagen.', 'error');
  }

  function restrictionLabel(r: ChatRestrictionInfo): string {
    if (r.type === 'ban') return 'Ban';
    if (!r.expiresAt) return 'Timeout';
    const rem = Math.max(0, Math.ceil((r.expiresAt - Date.now()) / 60000));
    return `Timeout (${rem} min)`;
  }
</script>

<section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
  <h2 class="font-semibold">Chat-Moderation</h2>

  <div>
    <p class="mb-1 text-sm text-zinc-400">Moderatoren</p>
    <form onsubmit={addMod} class="mb-2 flex gap-2">
      <input
        bind:value={handle}
        placeholder="@handle"
        class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
      />
      <button
        type="submit"
        disabled={busy}
        class="bg-accent hover:bg-accent-hover shrink-0 rounded-lg px-4 text-sm font-semibold text-white disabled:opacity-50"
      >
        Hinzufügen
      </button>
    </form>
    {#if moderators.length === 0}
      <p class="text-sm text-zinc-500">Noch keine Moderatoren.</p>
    {:else}
      <ul class="space-y-1">
        {#each moderators as mod (mod.userId)}
          <li class="bg-surface-2 flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm">
            {#if mod.avatarUrl}
              <img src={resolveUrl(mod.avatarUrl)} alt="" class="h-6 w-6 rounded-full object-cover" />
            {/if}
            <span>{mod.displayName}</span>
            <button
              onclick={() => removeMod(mod.userId)}
              class="ml-auto text-xs text-red-400 hover:underline"
            >
              Entfernen
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>

  {#if restrictions.length > 0}
    <div>
      <p class="mb-1 text-sm text-zinc-400">Aktive Sperren</p>
      <ul class="space-y-1">
        {#each restrictions as r (r.id)}
          <li class="bg-surface-2 flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm">
            <span>{r.displayName}</span>
            <span class="rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] text-red-400">
              {restrictionLabel(r)}
            </span>
            <button onclick={() => unban(r.userId)} class="ml-auto text-xs text-accent hover:underline">
              Aufheben
            </button>
          </li>
        {/each}
      </ul>
    </div>
  {/if}
</section>
