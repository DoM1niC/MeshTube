<script lang="ts">
  import { untrack } from 'svelte';
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import HandlePicker from '#lib/components/HandlePicker.svelte';
  import type { ChatModerator, ChatRestrictionInfo } from '@meshtube/shared';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { toast } from '#lib/ui.svelte.ts';

  let { channelId, streamId }: { channelId: string; streamId: string } = $props();

  let moderators = $state<ChatModerator[]>([]);
  let restrictions = $state<ChatRestrictionInfo[]>([]);
  let handle = $state('');
  let busy = $state(false);

  async function load() {
    const [modRes, resRes] = await Promise.all([
      apiFetch(`/api/v1/chat/channel/${channelId}/moderators`).catch(() => null),
      apiFetch(`/api/v1/chat/${streamId}/restrictions`).catch(() => null),
    ]);
    if (modRes?.ok) moderators = (await modRes.json()) as ChatModerator[];
    if (resRes?.ok) restrictions = (await resRes.json()) as ChatRestrictionInfo[];
  }

  // Nur bei echtem Wechsel neu laden: Props sind Getter, und das Dashboard
  // ersetzt sein Stream-Objekt bei jedem Stats-Poll — `load` las beide IDs und
  // holte Moderatoren und Sperren dadurch alle 3 s neu.
  const source = $derived(`${channelId}/${streamId}`);
  $effect(() => {
    void source;
    untrack(() => void load());
  });

  async function addMod(event: SubmitEvent) {
    event.preventDefault();
    await addModerator(handle);
  }

  async function addModerator(raw: string) {
    const h = raw.trim().replace(/^@/, '');
    if (!h || busy) return;
    busy = true;
    const res = await apiFetch(`/api/v1/chat/channel/${channelId}/moderators`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: h }),
    }).catch(() => null);
    // Auch bei Netzfehler freigeben — sonst bliebe das Hinzufügen gesperrt
    busy = false;
    if (!res) {
      toast(t('chat.modAddFailed'), 'error');
      return;
    }
    if (res.ok) {
      handle = '';
      toast(t('chat.modAdded'), 'success');
      await load();
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('chat.modAddFailed'), 'error');
    }
  }

  async function removeMod(userId: string) {
    const res = await apiFetch(`/api/v1/chat/channel/${channelId}/moderators/${userId}`, {
      method: 'DELETE',
    }).catch(() => null);
    if (res?.ok) {
      toast(t('chat.modRemoved'), 'success');
      await load();
    } else toast(t('chat.modRemoveFailed'), 'error');
  }

  async function unban(userId: string) {
    const res = await apiFetch(`/api/v1/chat/${streamId}/mod/unban`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId }),
    }).catch(() => null);
    if (res?.ok) {
      toast(t('chat.unbanned'), 'success');
      await load();
    } else toast(t('chat.actionFailed'), 'error');
  }

  function restrictionLabel(r: ChatRestrictionInfo): string {
    if (r.type === 'ban') return t('chat.restrictionBan');
    if (!r.expiresAt) return t('chat.timeout');
    const rem = Math.max(0, Math.ceil((r.expiresAt - Date.now()) / 60000));
    return t('chat.timeoutRemaining', { minutes: rem });
  }
</script>

<section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
  <h2 class="font-semibold">{t('chat.moderationTitle')}</h2>

  <div>
    <p class="mb-1 text-sm text-zinc-400">{t('chat.moderators')}</p>
    <form onsubmit={addMod} class="mb-2 flex gap-2">
      <!-- Ohne `exclude`: ChatModerator trägt nur die User-ID, keinen Handle.
           Ein doppeltes Hinzufügen ist serverseitig ohnehin folgenlos. -->
      <HandlePicker
        bind:value={handle}
        onPick={(picked) => void addModerator(picked)}
        class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
      />
      <button
        type="submit"
        disabled={busy}
        class="bg-accent hover:bg-accent-hover shrink-0 rounded-lg px-4 text-sm font-semibold text-white disabled:opacity-50"
      >
        {t('chat.add')}
      </button>
    </form>
    {#if moderators.length === 0}
      <p class="text-sm text-zinc-500">{t('chat.noModerators')}</p>
    {:else}
      <ul class="space-y-1">
        {#each moderators as mod (mod.userId)}
          <li class="bg-surface-2 flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm">
            {#if mod.avatarUrl}
              <img
                src={resolveUrl(mod.avatarUrl)}
                alt=""
                class="h-6 w-6 rounded-full object-cover"
              />
            {/if}
            <span>{mod.displayName}</span>
            <button
              onclick={() => removeMod(mod.userId)}
              class="ml-auto text-xs text-red-400 hover:underline"
            >
              {t('chat.remove')}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </div>

  {#if restrictions.length > 0}
    <div>
      <p class="mb-1 text-sm text-zinc-400">{t('chat.activeRestrictions')}</p>
      <ul class="space-y-1">
        {#each restrictions as r (r.id)}
          <li class="bg-surface-2 flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm">
            <span>{r.displayName}</span>
            {#if r.guest}
              <!-- Gast-Sperren gelten auch für sein letztes Netz (Hinweis im Titel) -->
              <span
                class="bg-surface-3 rounded px-1 text-[10px] font-medium text-zinc-400"
                title={t('chat.guestRestrictionHint')}>{t('chat.guestBadge')}</span
              >
            {/if}
            <span class="rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] text-red-400">
              {restrictionLabel(r)}
            </span>
            <button
              onclick={() => unban(r.userId)}
              class="ml-auto text-xs text-accent-text hover:underline"
            >
              {t('chat.lift')}
            </button>
          </li>
        {/each}
      </ul>
    </div>
  {/if}
</section>
