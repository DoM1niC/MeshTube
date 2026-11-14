<script lang="ts">
  // Kreis-Verwaltung für einen LIVESTREAM (access='circle').
  //
  // Bewusst eine eigene Liste je Stream statt der Kanal-Mitglieder: ein
  // öffentlicher Kanal soll einzelne Streams an einen geschlossenen Kreis
  // senden können, ohne den ganzen Kanal einzuschränken.
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { intlLocale } from '#lib/format.ts';
  import { toast } from '#lib/ui.svelte.ts';

  interface Member {
    id: string;
    displayName: string;
    email: string;
    avatarUrl: string | null;
  }

  let { channelId }: { channelId: string } = $props();

  let members = $state<Member[]>([]);
  let query = $state('');
  let results = $state<Member[]>([]);
  let searching = $state(false);

  const memberIds = $derived(new Set(members.map((m) => m.id)));

  async function load() {
    const res = await apiFetch(`/api/v1/live/studio/${channelId}/audience-members`);
    if (res.ok) members = (await res.json()) as Member[];
  }
  $effect(() => {
    void channelId;
    void load();
  });

  // Suche entprellen — jede Taste eine Abfrage wäre bei einer Nutzerliste teuer.
  $effect(() => {
    const q = query.trim();
    if (!q) {
      results = [];
      return;
    }
    searching = true;
    // Eine Antwort auf die VORIGE Eingabe darf weder die neue Trefferliste
    // überschreiben noch ein inzwischen geleertes Feld wieder füllen
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch(
          `/api/v1/live/studio/${channelId}/audience-search?q=${encodeURIComponent(q)}`,
        );
        if (res.ok && !cancelled) results = (await res.json()) as Member[];
      } catch {
        /* offline — Trefferliste bleibt, wie sie ist */
      } finally {
        if (!cancelled) searching = false;
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });

  async function add(user: Member) {
    const res = await apiFetch(`/api/v1/live/studio/${channelId}/audience-members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: user.id }),
    }).catch(() => null);
    if (res?.ok) {
      members = [...members, user].sort((a, b) =>
        a.displayName.localeCompare(b.displayName, intlLocale()),
      );
      query = '';
      results = [];
    } else {
      toast(t('chat.actionFailed'), 'error');
    }
  }

  async function remove(user: Member) {
    const res = await apiFetch(`/api/v1/live/studio/${channelId}/audience-members/${user.id}`, {
      method: 'DELETE',
    }).catch(() => null);
    if (res?.ok) members = members.filter((m) => m.id !== user.id);
    else toast(t('chat.actionFailed'), 'error');
  }
</script>

<div class="space-y-3">
  <p class="text-sm font-medium">{t('live.circleMembers')}</p>

  <div class="relative">
    <input
      bind:value={query}
      placeholder={t('chat.add')}
      class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
    />
    {#if results.length > 0}
      <div
        class="border-line bg-surface-2 absolute z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-lg border shadow-xl"
      >
        {#each results as user (user.id)}
          <button
            type="button"
            disabled={memberIds.has(user.id)}
            onclick={() => add(user)}
            class="hover:bg-surface-3 flex w-full items-center gap-2 px-3 py-2 text-left text-sm disabled:opacity-40"
          >
            {#if user.avatarUrl}
              <img
                src={resolveUrl(user.avatarUrl)}
                alt=""
                class="h-6 w-6 rounded-full object-cover"
              />
            {:else}
              <span
                class="from-accent flex h-6 w-6 items-center justify-center rounded-full bg-gradient-to-br to-purple-600 text-[10px] font-bold text-white"
              >
                {user.displayName.slice(0, 1).toUpperCase()}
              </span>
            {/if}
            <span class="min-w-0 flex-1 truncate">{user.displayName}</span>
            <span class="truncate text-xs text-zinc-500">{user.email}</span>
          </button>
        {/each}
      </div>
    {:else if searching && query.trim()}
      <p class="mt-1 text-xs text-zinc-500">…</p>
    {/if}
  </div>

  {#if members.length === 0}
    <p class="text-xs text-zinc-500">{t('chat.noModerators')}</p>
  {:else}
    <ul class="space-y-1">
      {#each members as member (member.id)}
        <li class="border-line bg-surface-2/40 flex items-center gap-2 rounded-lg border px-3 py-2">
          {#if member.avatarUrl}
            <img
              src={resolveUrl(member.avatarUrl)}
              alt=""
              class="h-7 w-7 rounded-full object-cover"
            />
          {:else}
            <span
              class="from-accent flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br to-purple-600 text-xs font-bold text-white"
            >
              {member.displayName.slice(0, 1).toUpperCase()}
            </span>
          {/if}
          <span class="min-w-0 flex-1 truncate text-sm">{member.displayName}</span>
          <button
            type="button"
            onclick={() => remove(member)}
            class="shrink-0 text-xs text-red-400 hover:underline"
          >
            {t('chat.remove')}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>
