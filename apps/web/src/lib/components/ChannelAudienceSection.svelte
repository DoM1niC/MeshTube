<script lang="ts">
  // Studio-Abschnitt „Sichtbarkeit": steuert, wer den Kanal + ALLE seine Inhalte
  // sieht (öffentlich / nur registrierte / privat / ausgewählter Nutzer-Kreis).
  import { apiFetch, resolveUrl } from '$lib/api';
  import type { ChannelAudience } from '@meshtube/shared';
  import Select from '$lib/components/Select.svelte';
  import { toast } from '$lib/ui.svelte';

  let { channelId, initial }: { channelId: string; initial: ChannelAudience } = $props();

  let audience = $state<ChannelAudience>(initial);
  let saving = $state(false);

  const options = [
    { value: 'public', label: 'Öffentlich — für alle sichtbar' },
    { value: 'registered', label: 'Nur registrierte Nutzer' },
    { value: 'private', label: 'Privat — nur ich, Bearbeiter & Admins' },
    { value: 'circle', label: 'Nutzer-Kreis — ausgewählte Personen' },
  ];
  const hints: Record<ChannelAudience, string> = {
    public: 'Kanal und Videos erscheinen überall (Startseite, Suche, Föderation).',
    registered: 'Nur angemeldete Nutzer sehen Kanal und Videos — nichts für Gäste, keine Föderation.',
    private: 'Nur du (plus Bearbeiter und Admins) siehst den Kanal und seine Inhalte.',
    circle: 'Zusätzlich zu dir/Bearbeitern/Admins sehen nur die unten ausgewählten Nutzer den Kanal.',
  };

  async function onChange(next: ChannelAudience) {
    const prev = audience;
    audience = next;
    saving = true;
    const res = await apiFetch(`/api/v1/channels/${channelId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audience: next }),
    });
    saving = false;
    if (res.ok) {
      toast('Sichtbarkeit gespeichert.', 'success');
    } else {
      audience = prev;
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Speichern fehlgeschlagen.', 'error');
    }
  }

  // ── Nutzer-Kreis (nur bei audience='circle') ─────────────────────────
  interface Member {
    id: string;
    displayName: string;
    email: string;
    avatarUrl: string | null;
  }
  let members = $state<Member[]>([]);
  let query = $state('');
  let results = $state<Member[]>([]);
  let debounce: ReturnType<typeof setTimeout> | undefined;

  async function loadMembers() {
    const res = await apiFetch(`/api/v1/channels/${channelId}/audience-members`);
    if (res.ok) members = (await res.json()) as Member[];
  }

  // Mitglieder laden, sobald der Kreis-Modus aktiv ist
  $effect(() => {
    if (audience === 'circle') void loadMembers();
  });

  function onSearch() {
    clearTimeout(debounce);
    debounce = setTimeout(async () => {
      const q = query.trim();
      if (!q) {
        results = [];
        return;
      }
      const res = await apiFetch(
        `/api/v1/channels/${channelId}/audience-members/search?q=${encodeURIComponent(q)}`,
      );
      const all = res.ok ? ((await res.json()) as Member[]) : [];
      const have = new Set(members.map((m) => m.id));
      results = all.filter((u) => !have.has(u.id));
    }, 250);
  }

  async function add(user: Member) {
    const res = await apiFetch(`/api/v1/channels/${channelId}/audience-members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: user.id }),
    });
    if (res.ok) {
      members = (await res.json()) as Member[];
      query = '';
      results = [];
    } else {
      toast('Hinzufügen fehlgeschlagen.', 'error');
    }
  }

  async function remove(user: Member) {
    const res = await apiFetch(`/api/v1/channels/${channelId}/audience-members/${user.id}`, {
      method: 'DELETE',
    });
    if (res.ok) members = members.filter((m) => m.id !== user.id);
    else toast('Entfernen fehlgeschlagen.', 'error');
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

<section class="border-line bg-surface-2 rounded-2xl border p-5">
  <h2 class="mb-1 flex items-center gap-2 font-semibold">
    Sichtbarkeit
    {#if audience !== 'public'}
      <span class="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-400">
        eingeschränkt
      </span>
    {/if}
  </h2>
  <p class="mb-3 text-sm text-zinc-400">
    Legt fest, wer diesen Kanal und alle seine Videos sehen darf.
  </p>

  <div class="max-w-md">
    <Select
      value={audience}
      {options}
      disabled={saving}
      onChange={(v) => void onChange(v as ChannelAudience)}
    />
  </div>
  <p class="mt-2 text-xs text-zinc-500">{hints[audience]}</p>

  {#if audience === 'circle'}
    <div class="border-line mt-4 border-t pt-4">
      <h3 class="mb-2 text-sm font-semibold">Erlaubte Nutzer ({members.length})</h3>

      <div class="relative max-w-md">
        <input
          type="search"
          bind:value={query}
          oninput={onSearch}
          placeholder="Nutzer suchen (Name oder E-Mail) …"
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
        <p class="mt-3 text-sm text-zinc-500">
          Noch niemand ausgewählt — außer dir, Bearbeitern und Admins sieht niemand den Kanal.
        </p>
      {:else}
        <ul class="mt-3 space-y-2">
          {#each members as m (m.id)}
            <li
              class="border-line bg-surface-2/40 flex items-center gap-3 rounded-lg border px-3 py-2"
            >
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
                Entfernen
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
</section>
