<script lang="ts">
  import { apiFetch, resolveUrl } from '$lib/api';
  import QuotaInput from '$lib/components/QuotaInput.svelte';
  import Select from '$lib/components/Select.svelte';
  import SortHeader from '$lib/components/SortHeader.svelte';
  import { formatBytes, formatRelativeTime } from '$lib/format';
  import { confirmDialog, toast } from '$lib/ui.svelte';
  import type { AdminUser } from './+page';

  let { data } = $props();

  // Moderatoren sehen die Liste, dürfen aber nur sperren — Rollen, Kontingente,
  // Streaming-Freigabe und Löschen bleiben Admins vorbehalten.
  const isAdmin = $derived(data.user?.role === 'admin');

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

  async function saveQuota(
    user: AdminUser,
    field: 'videoQuotaBytes' | 'videoQuotaDailyBytes',
    value: number,
  ) {
    const res = await apiFetch(`/api/v1/admin/users/${user.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [field]: value }),
    });
    if (res.ok) {
      user[field] = value;
      toast(
        value === -1
          ? 'Kontingent auf unbegrenzt gesetzt.'
          : `Kontingent auf ${formatBytes(value)} gesetzt.`,
        'success',
      );
    } else {
      toast(await apiErrorMessage(res, 'Kontingent konnte nicht gespeichert werden.'), 'error');
      await refresh();
    }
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
  <!-- Mobile: Karten-Liste statt horizontal scrollender Tabelle -->
  <div class="space-y-2 md:hidden">
    {#each items as user (user.id)}
      <div class="border-line bg-surface-2/40 rounded-xl border p-3">
        <div class="flex items-center gap-3">
          <div class="bg-surface-3 h-9 w-9 shrink-0 overflow-hidden rounded-full">
            {#if user.avatarUrl}
              <img src={resolveUrl(user.avatarUrl)} alt="" class="h-full w-full object-cover" />
            {:else}
              <div
                class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-xs font-bold text-white"
              >
                {user.displayName.slice(0, 1).toUpperCase()}
              </div>
            {/if}
          </div>
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-medium">{user.displayName}</p>
            <p class="truncate text-xs text-zinc-500">{user.email}</p>
          </div>
          {#if user.banned}
            <span
              class="shrink-0 rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-400"
            >
              Gesperrt
            </span>
          {/if}
        </div>
        <div class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
          <span>{user.authProvider === 'oidc' ? 'SSO' : 'Lokal'}</span>
          <span>·</span>
          <span>
            {user.role === 'admin' ? 'Admin' : user.role === 'moderator' ? 'Moderator' : 'Nutzer'}
          </span>
          <span>·</span>
          <span class="tabular-nums">{formatBytes(user.storageUsedBytes)} belegt</span>
          <span>·</span>
          <span>{formatRelativeTime(user.createdAt)}</span>
        </div>
        {#if isAdmin}
          <div class="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
            <Select
              value={user.role}
              options={[
                { value: 'user', label: 'Nutzer' },
                { value: 'moderator', label: 'Moderator' },
                { value: 'admin', label: 'Admin' },
              ]}
              onChange={(v) => void changeRole(user, v)}
              class="py-1"
            />
            <label class="inline-flex cursor-pointer items-center gap-1.5 text-xs text-zinc-400">
              <input
                type="checkbox"
                checked={user.canLivestream}
                onchange={(event) =>
                  void toggleLivestream(user, (event.currentTarget as HTMLInputElement).checked)}
                class="accent-accent h-4 w-4"
              />
              Streaming
            </label>
          </div>
          <div class="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
            <span class="inline-flex items-center gap-1.5 text-zinc-400">
              Kontingent
              <QuotaInput
                value={user.videoQuotaBytes}
                label="Videokontingent von {user.displayName}"
                onchange={(v) => void saveQuota(user, 'videoQuotaBytes', v)}
              />
            </span>
            <span class="inline-flex items-center gap-1.5 text-zinc-400">
              Täglich
              <QuotaInput
                value={user.videoQuotaDailyBytes}
                label="Tägliches Limit von {user.displayName}"
                onchange={(v) => void saveQuota(user, 'videoQuotaDailyBytes', v)}
              />
            </span>
          </div>
        {/if}
        <div class="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          {#if user.banned}
            <button
              onclick={() => void setBanned(user, false)}
              class="text-accent text-sm font-medium"
            >
              Entsperren
            </button>
          {:else if isAdmin || user.role === 'user'}
            <button
              onclick={() => void setBanned(user, true)}
              class="text-sm font-medium text-amber-400"
            >
              Sperren
            </button>
          {/if}
          {#if isAdmin}
            <button onclick={() => void deleteUser(user)} class="text-sm font-medium text-red-400">
              Löschen
            </button>
          {/if}
        </div>
      </div>
    {/each}
  </div>

  <!-- Desktop/Tablet: Tabelle -->
  <div class="border-line hidden overflow-x-auto rounded-xl border md:block">
    <table class="w-full min-w-[1080px] text-left text-sm">
      <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
        <tr>
          <SortHeader label="Nutzer" column="displayName" {sort} {dir} {onSort} />
          <SortHeader label="E-Mail" column="email" {sort} {dir} {onSort} />
          <th class="px-4 py-3">Anmeldung</th>
          <SortHeader label="Rolle" column="role" {sort} {dir} {onSort} />
          <th class="px-4 py-3">Status</th>
          <th class="px-4 py-3">Streaming</th>
          <SortHeader label="Videokontingent" column="quota" {sort} {dir} {onSort} />
          <th class="px-4 py-3">Tägliches Limit</th>
          <SortHeader label="Gesamtgröße" column="storage" {sort} {dir} {onSort} />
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
              {#if isAdmin}
                <Select
                  value={user.role}
                  options={[
                    { value: 'user', label: 'Nutzer' },
                    { value: 'moderator', label: 'Moderator' },
                    { value: 'admin', label: 'Admin' },
                  ]}
                  onChange={(v) => void changeRole(user, v)}
                  class="py-1"
                />
              {:else}
                <span class="text-zinc-400">
                  {user.role === 'admin'
                    ? 'Admin'
                    : user.role === 'moderator'
                      ? 'Moderator'
                      : 'Nutzer'}
                </span>
              {/if}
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
                  disabled={!isAdmin}
                  onchange={(event) =>
                    void toggleLivestream(user, (event.currentTarget as HTMLInputElement).checked)}
                  class="accent-accent h-4 w-4 disabled:opacity-50"
                />
                erlaubt
              </label>
            </td>
            <td class="px-4 py-3">
              {#if isAdmin}
                <QuotaInput
                  value={user.videoQuotaBytes}
                  label="Videokontingent von {user.displayName}"
                  onchange={(v) => void saveQuota(user, 'videoQuotaBytes', v)}
                />
              {:else}
                <span class="text-zinc-400 tabular-nums">{formatBytes(user.videoQuotaBytes)}</span>
              {/if}
            </td>
            <td class="px-4 py-3">
              {#if isAdmin}
                <QuotaInput
                  value={user.videoQuotaDailyBytes}
                  label="Tägliches Limit von {user.displayName}"
                  onchange={(v) => void saveQuota(user, 'videoQuotaDailyBytes', v)}
                />
              {:else}
                <span class="text-zinc-400 tabular-nums">
                  {formatBytes(user.videoQuotaDailyBytes)}
                </span>
              {/if}
            </td>
            <td
              class="px-4 py-3 tabular-nums {user.videoQuotaBytes >= 0 &&
              user.storageUsedBytes > user.videoQuotaBytes
                ? 'font-medium text-red-400'
                : 'text-zinc-300'}"
            >
              {formatBytes(user.storageUsedBytes)}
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
              {:else if isAdmin || user.role === 'user'}
                <!-- Moderatoren dürfen nur normale Nutzer sperren -->
                <button
                  onclick={() => void setBanned(user, true)}
                  class="text-sm text-amber-400 hover:underline"
                >
                  Sperren
                </button>
              {/if}
              {#if isAdmin}
                <button
                  onclick={() => void deleteUser(user)}
                  class="ml-3 text-sm text-red-400 hover:underline"
                >
                  Löschen
                </button>
              {/if}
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
