<script lang="ts">
  import { t } from '#lib/i18n/index.svelte.ts';
  // Nutzer-Kreis verwalten (Suche + Liste). Wird von der Kanal-Sichtbarkeit und
  // von der Video-Sichtbarkeit genutzt — beide Seiten sprechen dieselbe
  // API-Form: GET/POST <baseUrl>, DELETE <baseUrl>/<userId>, GET <baseUrl>/search?q=
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { toast } from '#lib/ui.svelte.ts';

  interface Member {
    id: string;
    displayName: string;
    email: string;
    avatarUrl: string | null;
  }

  let {
    baseUrl,
    emptyHint,
  }: {
    baseUrl: string;
    emptyHint: string;
  } = $props();

  let members = $state<Member[]>([]);
  let query = $state('');
  let results = $state<Member[]>([]);
  let debounce: ReturnType<typeof setTimeout> | undefined;

  // Bei Wechsel der Quelle (anderes Video/anderer Kanal) neu laden
  $effect(() => {
    void loadMembers(baseUrl);
  });

  async function loadMembers(url: string) {
    const res = await apiFetch(url).catch(() => null);
    if (!res?.ok) return;
    const list = (await res.json()) as Member[];
    // Quelle inzwischen gewechselt → die späte Antwort gehört zur alten
    if (url === baseUrl) members = list;
  }

  function onSearch() {
    clearTimeout(debounce);
    debounce = setTimeout(async () => {
      const q = query.trim();
      if (!q) {
        results = [];
        return;
      }
      const res = await apiFetch(`${baseUrl}/search?q=${encodeURIComponent(q)}`).catch(() => null);
      const all = res?.ok ? ((await res.json()) as Member[]) : [];
      // Inzwischen weitergetippt (oder Feld geleert): Diese Antwort ist überholt
      if (q !== query.trim()) return;
      const have = new Set(members.map((m) => m.id));
      results = all.filter((u) => !have.has(u.id));
    }, 250);
  }

  async function add(user: Member) {
    const res = await apiFetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: user.id }),
    }).catch(() => null);
    if (res?.ok) {
      members = (await res.json()) as Member[];
      query = '';
      results = [];
    } else {
      toast(t('common.addFailed'), 'error');
    }
  }

  async function remove(user: Member) {
    const res = await apiFetch(`${baseUrl}/${user.id}`, { method: 'DELETE' }).catch(() => null);
    if (res?.ok) members = members.filter((m) => m.id !== user.id);
    else toast(t('common.removeFailed'), 'error');
  }
</script>

{#snippet avatar(m: Member)}
  <div class="bg-surface-3 h-8 w-8 shrink-0 overflow-hidden rounded-full">
    {#if m.avatarUrl}
      <img src={resolveUrl(m.avatarUrl)} alt="" class="h-full w-full object-cover" />
    {:else}
      <div
        class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-xs font-bold text-white"
      >
        {m.displayName.slice(0, 1).toUpperCase()}
      </div>
    {/if}
  </div>
{/snippet}

<h3 class="mb-2 text-sm font-semibold">{t('studio.allowedUsers', { n: members.length })}</h3>

<div class="relative max-w-md">
  <input
    type="search"
    bind:value={query}
    oninput={onSearch}
    placeholder={t('admin.searchUsersPlaceholder')}
    class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
  />
  {#if results.length > 0}
    <div
      class="border-line bg-surface-2 absolute z-10 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border shadow-xl"
    >
      {#each results as u (u.id)}
        <button
          type="button"
          onclick={() => void add(u)}
          class="hover:bg-surface-3 flex w-full items-center gap-3 px-3 py-2 text-left"
        >
          {@render avatar(u)}
          <div class="min-w-0">
            <p class="truncate text-sm font-medium">{u.displayName}</p>
            <p class="truncate text-xs text-zinc-500">{u.email}</p>
          </div>
        </button>
      {/each}
    </div>
  {/if}
</div>

{#if members.length === 0}
  <p class="mt-3 text-sm text-zinc-500">{emptyHint}</p>
{:else}
  <ul class="mt-3 space-y-2">
    {#each members as m (m.id)}
      <li class="border-line bg-surface-2/40 flex items-center gap-3 rounded-lg border px-3 py-2">
        {@render avatar(m)}
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-medium">{m.displayName}</p>
          <p class="truncate text-xs text-zinc-500">{m.email}</p>
        </div>
        <button
          type="button"
          onclick={() => void remove(m)}
          class="shrink-0 text-sm font-medium text-red-400 hover:underline"
        >
          {t('common.remove')}
        </button>
      </li>
    {/each}
  </ul>
{/if}
