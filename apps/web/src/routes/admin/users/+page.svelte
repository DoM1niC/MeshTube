<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import Select from '$lib/components/Select.svelte';
  import SortHeader from '$lib/components/SortHeader.svelte';
  import { formatRelativeTime } from '$lib/format';
  import { confirmDialog, toast } from '$lib/ui.svelte';
  import type { AdminUser } from './+page';

  let { data } = $props();

  let query = $state('');
  let items = $state<AdminUser[]>([...data.users.items]);
  let nextCursor = $state<number | null>(data.users.nextCursor);
  let loadingMore = $state(false);
  let sort = $state('createdAt');
  let dir = $state<'asc' | 'desc'>('desc');

  async function fetchPage(cursor: number | null) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- lokaler Query-Builder, kein reaktiver State
    const params = new URLSearchParams();
    const q = query.trim();
    if (q) params.set('q', q);
    if (cursor) params.set('cursor', String(cursor));
    params.set('sort', sort);
    params.set('dir', dir);
    const res = await apiFetch(`/api/v1/admin/users?${params.toString()}`);
    if (!res.ok) return null;
    return (await res.json()) as { items: AdminUser[]; nextCursor: number | null };
  }

  // Header-Klick: gleiche Spalte → Richtung umkehren; neue Spalte → sinnvoller
  // Default (Datum absteigend, Text aufsteigend). Danach erste Seite neu laden.
  function onSort(column: string) {
    if (sort === column) dir = dir === 'asc' ? 'desc' : 'asc';
    else {
      sort = column;
      dir = column === 'createdAt' ? 'desc' : 'asc';
    }
    void refresh();
  }

  // von Suche + Mod-Aktionen genutzt: erste Seite mit aktuellem Filter neu laden
  async function refresh() {
    const page = await fetchPage(null);
    if (page) {
      items = page.items;
      nextCursor = page.nextCursor;
    }
  }

  async function loadMore() {
    if (loadingMore || nextCursor === null) return;
    loadingMore = true;
    const page = await fetchPage(nextCursor);
    if (page) {
      items = [...items, ...page.items];
      nextCursor = page.nextCursor;
    }
    loadingMore = false;
  }

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  function onSearchInput() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => void refresh(), 300);
  }

  async function apiErrorMessage(res: Response, fallback: string): Promise<string> {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    return body?.error?.message ?? fallback;
  }

  async function changeRole(user: AdminUser, role: string) {
    const res = await apiFetch(`/api/v1/admin/users/${user.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role }),
    });
    if (res.ok) {
      toast('Rolle aktualisiert.', 'success');
    } else {
      toast(await apiErrorMessage(res, 'Rolle konnte nicht geändert werden.'), 'error');
    }
    await refresh();
  }

  async function setBanned(user: AdminUser, banned: boolean) {
    if (banned) {
      const ok = await confirmDialog({
        title: 'Nutzer sperren?',
        message: `„${user.displayName}" (${user.email}) kann sich danach nicht mehr anmelden.`,
        confirmLabel: 'Sperren',
        danger: true,
      });
      if (!ok) return;
    }
    const res = await apiFetch(`/api/v1/admin/users/${user.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ banned }),
    });
    if (res.ok) toast(banned ? 'Nutzer gesperrt.' : 'Nutzer entsperrt.', 'success');
    else toast(await apiErrorMessage(res, 'Aktion fehlgeschlagen.'), 'error');
    await refresh();
  }

  async function toggleLivestream(user: AdminUser, canLivestream: boolean) {
    const res = await apiFetch(`/api/v1/admin/users/${user.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ canLivestream }),
    });
    if (res.ok)
      toast(canLivestream ? 'Streaming freigeschaltet.' : 'Streaming entzogen.', 'success');
    else toast(await apiErrorMessage(res, 'Aktion fehlgeschlagen.'), 'error');
    await refresh();
  }

  async function deleteUser(user: AdminUser) {
    const ok = await confirmDialog({
      title: 'Nutzer löschen?',
      message: `„${user.displayName}" (${user.email}) wird endgültig gelöscht — inklusive aller Kanäle und Videos.`,
      confirmLabel: 'Löschen',
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/users/${user.id}`, { method: 'DELETE' });
    if (res.ok) toast('Nutzer gelöscht.', 'success');
    else toast(await apiErrorMessage(res, 'Löschen fehlgeschlagen.'), 'error');
    await refresh();
  }
</script>

<svelte:head>
  <title>Admin: Nutzer — MeshTube</title>
</svelte:head>

<div class="mb-4">
  <input
    type="search"
    bind:value={query}
    oninput={onSearchInput}
    placeholder="Nutzer suchen (Name oder E-Mail) …"
    class="border-line bg-surface-2 focus:border-accent w-full max-w-sm rounded-lg border px-3 py-2 text-sm outline-none"
  />
</div>

{#if items.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">Keine Nutzer gefunden</p>
  </div>
{:else}
  <div class="border-line overflow-x-auto rounded-xl border">
    <table class="w-full min-w-[720px] text-left text-sm">
      <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
        <tr>
          <SortHeader label="Nutzer" column="displayName" {sort} {dir} {onSort} />
          <SortHeader label="E-Mail" column="email" {sort} {dir} {onSort} />
          <th class="px-4 py-3">Anmeldung</th>
          <SortHeader label="Rolle" column="role" {sort} {dir} {onSort} />
          <th class="px-4 py-3">Status</th>
          <th class="px-4 py-3">Streaming</th>
          <SortHeader label="Registriert" column="createdAt" {sort} {dir} {onSort} />
          <th class="px-4 py-3 text-right">Aktionen</th>
        </tr>
      </thead>
      <tbody class="divide-line divide-y">
        {#each items as user (user.id)}
          <tr class="hover:bg-surface-2/50">
            <td class="px-4 py-3">
              <div class="flex items-center gap-3">
                <div class="bg-surface-3 h-8 w-8 shrink-0 overflow-hidden rounded-full">
                  {#if user.avatarUrl}
                    <img
                      src={resolveUrl(user.avatarUrl)}
                      alt=""
                      class="h-full w-full object-cover"
                    />
                  {:else}
                    <div
                      class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-xs font-bold text-white"
                    >
                      {user.displayName.slice(0, 1).toUpperCase()}
                    </div>
                  {/if}
                </div>
                <span class="font-medium">{user.displayName}</span>
              </div>
            </td>
            <td class="px-4 py-3 text-zinc-400">{user.email}</td>
            <td class="px-4 py-3 text-zinc-400">
              {user.authProvider === 'oidc' ? 'SSO' : 'Lokal'}
            </td>
            <td class="px-4 py-3">
              <Select
                value={user.role}
                options={[
                  { value: 'user', label: 'Nutzer' },
                  { value: 'admin', label: 'Admin' },
                ]}
                onChange={(v) => void changeRole(user, v)}
                class="py-1"
              />
            </td>
            <td class="px-4 py-3">
              {#if user.banned}
                <span
                  class="rounded-full bg-red-500/15 px-2.5 py-1 text-xs font-medium text-red-400"
                >
                  Gesperrt
                </span>
              {:else}
                <span
                  class="rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-400"
                >
                  Aktiv
                </span>
              {/if}
            </td>
            <td class="px-4 py-3">
              <label class="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-400">
                <input
                  type="checkbox"
                  checked={user.canLivestream}
                  onchange={(event) =>
                    void toggleLivestream(user, (event.currentTarget as HTMLInputElement).checked)}
                  class="accent-accent h-4 w-4"
                />
                erlaubt
              </label>
            </td>
            <td class="px-4 py-3 text-zinc-400">{formatRelativeTime(user.createdAt)}</td>
            <td class="px-4 py-3 text-right whitespace-nowrap">
              {#if user.banned}
                <button
                  onclick={() => void setBanned(user, false)}
                  class="text-accent text-sm hover:underline"
                >
                  Entsperren
                </button>
              {:else}
                <button
                  onclick={() => void setBanned(user, true)}
                  class="text-sm text-amber-400 hover:underline"
                >
                  Sperren
                </button>
              {/if}
              <button
                onclick={() => void deleteUser(user)}
                class="ml-3 text-sm text-red-400 hover:underline"
              >
                Löschen
              </button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  {#if nextCursor !== null}
    <div class="mt-4 flex justify-center">
      <button
        onclick={() => void loadMore()}
        disabled={loadingMore}
        class="border-line bg-surface-2 hover:bg-surface-3 rounded-lg border px-5 py-2 text-sm font-medium transition-colors disabled:opacity-60"
      >
        {loadingMore ? 'Lädt …' : 'Mehr laden'}
      </button>
    </div>
  {/if}
{/if}
