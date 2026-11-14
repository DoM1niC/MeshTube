<script lang="ts">
  import { untrack } from 'svelte';
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import QuotaInput from '#lib/components/QuotaInput.svelte';
  import RowMenuButton from '#lib/components/RowMenuButton.svelte';
  import Select from '#lib/components/Select.svelte';
  import SortHeader from '#lib/components/SortHeader.svelte';
  import { formatBytes, formatRelativeTime } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import type { CommentMenuItem } from '#lib/menu.ts';
  import { pressMenu } from '#lib/pressMenu.ts';
  import { confirmDialog, toast, toggleActionMenu } from '#lib/ui.svelte.ts';
  import type { AdminUser } from './+page';

  let { data } = $props();

  // Die Pro-Nutzer-Freigabe ist nur sinnvoll, wenn NICHT ohnehin alle streamen
  // dürfen — sonst ist die Checkbox wirkungslos und wird ausgeblendet.
  const showStreamingToggle = $derived(
    data.livestreamingEnabled && data.livestreamPermission === 'selected',
  );

  // Moderatoren sehen die Liste, dürfen aber nur sperren — Rollen, Kontingente,
  // Streaming-Freigabe und Löschen bleiben Admins vorbehalten.
  const isAdmin = $derived(data.user?.role === 'admin');

  // Kontextmenü/Bottom-Sheet je Nutzer — nur Sperren/Entsperren + Löschen; Rolle,
  // Kontingent und Streaming bleiben Inline-Steuerelemente. Kann leer sein
  // (Moderator auf Admin/Moderator) → dann öffnet das Menü nicht.
  function menuItems(user: AdminUser): CommentMenuItem[] {
    const list: CommentMenuItem[] = [];
    if (user.banned) {
      list.push({
        key: 'unban',
        label: t('admin.unban'),
        icon: 'check',
        onSelect: () => void setBanned(user, false),
      });
    } else if (isAdmin || user.role === 'user') {
      list.push({
        key: 'ban',
        label: t('admin.ban'),
        icon: 'ban',
        onSelect: () => void setBanned(user, true),
      });
    }
    if (isAdmin) {
      list.push({
        key: 'delete',
        label: t('common.delete'),
        icon: 'delete',
        danger: true,
        onSelect: () => void deleteUser(user),
      });
    }
    return list;
  }

  let query = $state('');
  let items = $state<AdminUser[]>(untrack(() => [...data.users.items]));
  let nextCursor = $state<number | null>(untrack(() => data.users.nextCursor));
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
    const res = await apiFetch(`/api/v1/admin/users?${params.toString()}`).catch(() => null);
    if (!res?.ok) return null;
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
  // Zähler gegen veraltete Antworten: Die Antwort auf eine ältere Suche/Sortierung
  // darf die der neueren nicht überschreiben (und keine Seite des alten Filters anhängen)
  let listSeq = 0;

  async function refresh() {
    const seq = ++listSeq;
    const page = await fetchPage(null).catch(() => null);
    if (seq !== listSeq) return;
    if (page) {
      items = page.items;
      nextCursor = page.nextCursor;
    }
  }

  async function loadMore() {
    if (loadingMore || nextCursor === null) return;
    loadingMore = true;
    const seq = listSeq;
    const page = await fetchPage(nextCursor).catch(() => null);
    if (page && seq === listSeq) {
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

  // res === null: Netzfehler — dann gilt der Ersatztext
  async function apiErrorMessage(res: Response | null, fallback: string): Promise<string> {
    const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
    return body?.error?.message ?? fallback;
  }

  async function changeRole(user: AdminUser, role: string) {
    const res = await apiFetch(`/api/v1/admin/users/${user.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role }),
    }).catch(() => null);
    if (res?.ok) {
      toast(t('admin.roleUpdated'), 'success');
    } else {
      toast(await apiErrorMessage(res, t('admin.roleChangeFailed')), 'error');
    }
    await refresh();
  }

  async function setBanned(user: AdminUser, banned: boolean) {
    if (banned) {
      const ok = await confirmDialog({
        title: t('admin.banUserTitle'),
        message: t('admin.banUserMessage', { name: user.displayName, email: user.email }),
        confirmLabel: t('admin.ban'),
        danger: true,
      });
      if (!ok) return;
    }
    const res = await apiFetch(`/api/v1/admin/users/${user.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ banned }),
    }).catch(() => null);
    if (res?.ok) toast(banned ? t('admin.userBanned') : t('admin.userUnbanned'), 'success');
    else toast(await apiErrorMessage(res, t('admin.actionFailed')), 'error');
    await refresh();
  }

  async function toggleLivestream(user: AdminUser, canLivestream: boolean) {
    const res = await apiFetch(`/api/v1/admin/users/${user.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ canLivestream }),
    }).catch(() => null);
    if (res?.ok)
      toast(canLivestream ? t('admin.streamingEnabled') : t('admin.streamingRevoked'), 'success');
    else toast(await apiErrorMessage(res, t('admin.actionFailed')), 'error');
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
    }).catch(() => null);
    if (res?.ok) {
      user[field] = value;
      toast(
        value === -1
          ? t('admin.quotaSetUnlimited')
          : t('admin.quotaSetTo', { size: formatBytes(value) }),
        'success',
      );
    } else {
      toast(await apiErrorMessage(res, t('admin.quotaSaveFailed')), 'error');
      await refresh();
    }
  }

  async function deleteUser(user: AdminUser) {
    const ok = await confirmDialog({
      title: t('admin.deleteUserTitle'),
      message: t('admin.deleteUserMessage', { name: user.displayName, email: user.email }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/users/${user.id}`, { method: 'DELETE' }).catch(
      () => null,
    );
    if (res?.ok) toast(t('admin.userDeleted'), 'success');
    else toast(await apiErrorMessage(res, t('admin.deleteFailed')), 'error');
    await refresh();
  }
</script>

<svelte:head>
  <title>{pageTitle(t('admin.pageTitleUsers'))}</title>
</svelte:head>

<div class="mb-4">
  <input
    type="search"
    bind:value={query}
    oninput={onSearchInput}
    placeholder={t('admin.searchUsersPlaceholder')}
    class="border-line bg-surface-2 focus:border-accent w-full max-w-sm rounded-lg border px-3 py-2 text-sm outline-none"
  />
</div>

{#if items.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="font-medium">{t('admin.noUsersFound')}</p>
  </div>
{:else}
  <!-- Mobile: Karten-Liste statt horizontal scrollender Tabelle -->
  <div class="space-y-2 md:hidden">
    {#each items as user (user.id)}
      <div
        class="border-line bg-surface-2/40 rounded-xl border p-3"
        data-menu-toggle="context"
        use:pressMenu={{
          onOpen: (e) => {
            const its = menuItems(user);
            if (its.length)
              toggleActionMenu({
                key: user.id,
                title: user.displayName,
                items: its,
                x: e.x,
                y: e.y,
                variant: e.variant,
              });
          },
        }}
      >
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
              {t('admin.badgeBanned')}
            </span>
          {/if}
          {#if menuItems(user).length > 0}
            <RowMenuButton
              menuKey={user.id}
              title={user.displayName}
              items={() => menuItems(user)}
            />
          {/if}
        </div>
        <div class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
          <span>{user.authProvider === 'oidc' ? 'SSO' : t('admin.authLocal')}</span>
          <span>·</span>
          <span>
            {user.role === 'admin'
              ? t('topbar.roleAdmin')
              : user.role === 'moderator'
                ? t('topbar.roleModerator')
                : t('admin.roleUser')}
          </span>
          <span>·</span>
          <span class="tabular-nums">
            {t('admin.storageUsed', { size: formatBytes(user.storageUsedBytes) })}
          </span>
          <span>·</span>
          <span>{formatRelativeTime(user.createdAt)}</span>
        </div>
        {#if isAdmin}
          <div class="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
            <Select
              value={user.role}
              options={[
                { value: 'user', label: t('admin.roleUser') },
                { value: 'moderator', label: t('topbar.roleModerator') },
                { value: 'admin', label: t('topbar.roleAdmin') },
              ]}
              onChange={(v) => void changeRole(user, v)}
              class="py-1"
            />
            {#if showStreamingToggle}
              <label class="inline-flex cursor-pointer items-center gap-1.5 text-xs text-zinc-400">
                <input
                  type="checkbox"
                  checked={user.canLivestream}
                  onchange={(event) =>
                    void toggleLivestream(user, (event.currentTarget as HTMLInputElement).checked)}
                  class="accent-accent h-4 w-4"
                />
                {t('admin.streaming')}
              </label>
            {/if}
          </div>
          <div class="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
            <span class="inline-flex items-center gap-1.5 text-zinc-400">
              {t('admin.quota')}
              <QuotaInput
                value={user.videoQuotaBytes}
                label={t('admin.videoQuotaOf', { name: user.displayName })}
                onchange={(v) => void saveQuota(user, 'videoQuotaBytes', v)}
              />
            </span>
            <span class="inline-flex items-center gap-1.5 text-zinc-400">
              {t('admin.daily')}
              <QuotaInput
                value={user.videoQuotaDailyBytes}
                label={t('admin.dailyLimitOf', { name: user.displayName })}
                onchange={(v) => void saveQuota(user, 'videoQuotaDailyBytes', v)}
              />
            </span>
          </div>
        {/if}
      </div>
    {/each}
  </div>

  <!-- Desktop/Tablet: Tabelle -->
  <!-- Desktop: kompakte Tabelle ohne horizontales Scrollen — E-Mail/Anmeldung
       stehen in der Nutzer-Zelle, Streaming beim Status, Aktionen im 3-Punkte-Menü.
       „Registriert" blendet unter xl aus. -->
  <div class="border-line hidden overflow-x-auto rounded-xl border md:block">
    <table class="w-full table-fixed text-left text-sm">
      <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
        <tr>
          <!-- Prozentbreiten (Summe 100 %): bei table-fixed würde eine Spalte OHNE
               Angabe den gesamten Restplatz schlucken — genau das ließ „Nutzer"
               aufblähen, während der Rest gequetscht blieb und Aktionen rausragte.
               Die Breiten müssen aber auch die KOPFZEILEN fassen: eine zu enge
               Spalte lässt ihre Beschriftung über den rechten Rand laufen, und
               overflow-x-auto macht daraus eine horizontale Scrollbar. -->
          <SortHeader
            label={t('admin.users')}
            column="displayName"
            {sort}
            {dir}
            {onSort}
            class="w-[26%]"
          />
          <SortHeader
            label={t('admin.usrRoleCol')}
            column="role"
            {sort}
            {dir}
            {onSort}
            class="w-[15%]"
          />
          <th class="w-[12%] px-3 py-3">{t('studio.statusLabel')}</th>
          <SortHeader
            label={t('admin.storage')}
            column="storage"
            {sort}
            {dir}
            {onSort}
            class="w-[29%]"
          />
          <SortHeader
            label={t('admin.usrRegisteredCol')}
            column="createdAt"
            {sort}
            {dir}
            {onSort}
            class="hidden w-[12%] xl:table-cell"
          />
          <!-- Nur das 3-Punkte-Menü: die Beschriftung wäre breiter als die Spalte
               und würde überlaufen — für Screenreader bleibt sie erhalten. -->
          <th class="w-[6%] px-2 py-3 text-right">
            <span class="sr-only">{t('admin.actionsCol')}</span>
          </th>
        </tr>
      </thead>
      <tbody class="divide-line divide-y">
        {#each items as user (user.id)}
          <tr
            class="hover:bg-surface-2/50"
            data-menu-toggle="context"
            use:pressMenu={{
              onOpen: (e) => {
                const its = menuItems(user);
                if (its.length)
                  toggleActionMenu({
                    key: user.id,
                    title: user.displayName,
                    items: its,
                    x: e.x,
                    y: e.y,
                    variant: e.variant,
                  });
              },
            }}
          >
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
                <div class="min-w-0">
                  <div class="flex items-center gap-2">
                    <span class="truncate font-medium">{user.displayName}</span>
                    <span
                      class="border-line shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] text-zinc-500"
                    >
                      {user.authProvider === 'oidc' ? 'SSO' : t('admin.authLocal')}
                    </span>
                  </div>
                  <span class="block truncate text-xs text-zinc-500">{user.email}</span>
                </div>
              </div>
            </td>
            <td class="px-4 py-3">
              {#if isAdmin}
                <Select
                  value={user.role}
                  options={[
                    { value: 'user', label: t('admin.roleUser') },
                    { value: 'moderator', label: t('topbar.roleModerator') },
                    { value: 'admin', label: t('topbar.roleAdmin') },
                  ]}
                  onChange={(v) => void changeRole(user, v)}
                  class="py-1"
                />
              {:else}
                <span class="text-zinc-400">
                  {user.role === 'admin'
                    ? t('topbar.roleAdmin')
                    : user.role === 'moderator'
                      ? t('topbar.roleModerator')
                      : t('admin.roleUser')}
                </span>
              {/if}
            </td>
            <td class="px-4 py-3">
              {#if user.banned}
                <span
                  class="rounded-full bg-red-500/15 px-2.5 py-1 text-xs font-medium text-red-400"
                >
                  {t('admin.badgeBanned')}
                </span>
              {:else}
                <span
                  class="rounded-full bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-400"
                >
                  {t('admin.usrActive')}
                </span>
              {/if}
              {#if showStreamingToggle}
                <label
                  class="mt-1 flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-500"
                  title={t('admin.usrLivestreamAllowed')}
                >
                  <input
                    type="checkbox"
                    checked={user.canLivestream}
                    disabled={!isAdmin}
                    onchange={(event) =>
                      void toggleLivestream(
                        user,
                        (event.currentTarget as HTMLInputElement).checked,
                      )}
                    class="accent-accent h-3.5 w-3.5 disabled:opacity-50"
                  />
                  {t('admin.streaming')}
                </label>
              {/if}
            </td>
            <!-- Belegt + Kontingent + Tagslimit in EINER Spalte: drei eigene
                 Spalten quetschten die Tabelle sonst über die Breite hinaus. -->
            <td class="px-3 py-3">
              <p
                class="tabular-nums {user.videoQuotaBytes >= 0 &&
                user.storageUsedBytes > user.videoQuotaBytes
                  ? 'font-medium text-red-400'
                  : 'text-zinc-300'}"
              >
                {t('admin.storageUsed', { size: formatBytes(user.storageUsedBytes) })}
              </p>
              {#if isAdmin}
                <div class="mt-1 space-y-1">
                  <label class="flex items-center gap-1.5">
                    <span class="w-16 shrink-0 text-[10px] text-zinc-500">{t('admin.quota')}</span>
                    <QuotaInput
                      value={user.videoQuotaBytes}
                      label={t('admin.videoQuotaOf', { name: user.displayName })}
                      onchange={(v) => void saveQuota(user, 'videoQuotaBytes', v)}
                    />
                  </label>
                  <label class="flex items-center gap-1.5">
                    <span class="w-16 shrink-0 text-[10px] text-zinc-500">{t('admin.daily')}</span>
                    <QuotaInput
                      value={user.videoQuotaDailyBytes}
                      label={t('admin.dailyLimitOf', { name: user.displayName })}
                      onchange={(v) => void saveQuota(user, 'videoQuotaDailyBytes', v)}
                    />
                  </label>
                </div>
              {:else}
                <p class="mt-0.5 text-xs text-zinc-500 tabular-nums">
                  {formatBytes(user.videoQuotaBytes)} · {t('admin.usrPerDay', {
                    size: formatBytes(user.videoQuotaDailyBytes),
                  })}
                </p>
              {/if}
            </td>
            <td class="hidden px-4 py-3 text-zinc-400 xl:table-cell">
              {formatRelativeTime(user.createdAt)}
            </td>
            <td class="px-4 py-3 text-right">
              <!-- Aktionen kompakt im 3-Punkte-Menü (identisch zum Rechtsklick-Menü),
                   damit die Tabelle ohne horizontales Scrollen auskommt. -->
              {#if menuItems(user).length > 0}
                <div class="flex justify-end">
                  <RowMenuButton
                    menuKey={user.id}
                    title={user.displayName}
                    items={() => menuItems(user)}
                  />
                </div>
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
        {loadingMore ? t('admin.loading') : t('admin.loadMore')}
      </button>
    </div>
  {/if}
{/if}
