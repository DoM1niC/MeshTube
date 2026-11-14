<script lang="ts">
  import { untrack } from 'svelte';
  import { apiFetch } from '#lib/api.ts';
  import type { VideoCategory } from '@meshtube/shared';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';

  let { data } = $props();

  let cats = $state<VideoCategory[]>(untrack(() => structuredClone(data.categories)));
  let newName = $state('');
  let busy = $state(false);

  async function addCategory(event: SubmitEvent) {
    event.preventDefault();
    const name = newName.trim();
    if (!name || busy) return;
    busy = true;
    const res = await apiFetch('/api/v1/admin/categories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }).catch(() => null);
    busy = false;
    if (res?.ok) {
      const created = (await res.json()) as VideoCategory;
      cats.push({ ...created, videoCount: 0 });
      newName = '';
    } else {
      const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('admin.createFailed'), 'error');
    }
  }

  async function rename(cat: VideoCategory) {
    const name = cat.name.trim();
    if (!name) return;
    const res = await apiFetch(`/api/v1/admin/categories/${cat.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }).catch(() => null);
    if (res?.ok) {
      cat.name = name;
      toast(t('admin.saved'), 'success');
    } else {
      toast(t('admin.renameFailed'), 'error');
    }
  }

  // Reihenfolge: Positionen der beiden benachbarten Kategorien tauschen.
  async function move(index: number, dir: -1 | 1) {
    const j = index + dir;
    if (j < 0 || j >= cats.length || busy) return;
    busy = true;
    const a = cats[index];
    const b = cats[j];
    const posA = a.position;
    const posB = b.position;
    a.position = posB;
    b.position = posA;
    [cats[index], cats[j]] = [cats[j], cats[index]];
    await Promise.all([
      apiFetch(`/api/v1/admin/categories/${a.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ position: a.position }),
      }),
      apiFetch(`/api/v1/admin/categories/${b.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ position: b.position }),
      }),
    ]);
    busy = false;
  }

  async function remove(cat: VideoCategory) {
    const ok = await confirmDialog({
      title: t('admin.deleteCategoryTitle'),
      message: `${t('admin.deleteCategoryMessage', { name: cat.name })} ${
        cat.videoCount ? t('admin.deleteCategoryVideosHint', { count: cat.videoCount }) : ''
      }`,
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/categories/${cat.id}`, { method: 'DELETE' }).catch(
      () => null,
    );
    if (res?.ok) {
      cats = cats.filter((c) => c.id !== cat.id);
      toast(t('admin.categoryDeleted'), 'success');
    } else {
      toast(t('admin.deleteFailed'), 'error');
    }
  }
</script>

<svelte:head>
  <title>{pageTitle(t('admin.pageTitleCategories'))}</title>
</svelte:head>

<p class="mb-4 text-sm text-zinc-400">
  {t('admin.categoriesIntro')}
</p>

<form onsubmit={addCategory} class="mb-6 flex max-w-md gap-2">
  <input
    type="text"
    bind:value={newName}
    maxlength="50"
    placeholder={t('admin.newCategoryPlaceholder')}
    class="border-line bg-surface-2 focus:border-accent flex-1 rounded-lg border px-3 py-2 text-sm outline-none"
  />
  <button
    type="submit"
    disabled={busy || !newName.trim()}
    class="bg-accent hover:bg-accent-hover rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
  >
    {t('admin.add')}
  </button>
</form>

{#if cats.length === 0}
  <p class="text-sm text-zinc-500">{t('admin.noCategoriesYet')}</p>
{:else}
  <ul class="max-w-2xl space-y-2">
    {#each cats as cat, i (cat.id)}
      <li class="border-line bg-surface-2 flex items-center gap-2 rounded-xl border p-2.5">
        <div class="flex flex-col">
          <button
            onclick={() => move(i, -1)}
            disabled={i === 0 || busy}
            class="text-zinc-400 hover:text-zinc-100 disabled:opacity-30"
            aria-label={t('admin.moveUp')}
            title={t('admin.moveUp')}
          >
            <svg
              viewBox="0 0 24 24"
              class="h-4 w-4"
              fill="none"
              stroke="currentColor"
              stroke-width="2.5"
              stroke-linecap="round"
              stroke-linejoin="round"><path d="m6 15 6-6 6 6" /></svg
            >
          </button>
          <button
            onclick={() => move(i, 1)}
            disabled={i === cats.length - 1 || busy}
            class="text-zinc-400 hover:text-zinc-100 disabled:opacity-30"
            aria-label={t('admin.moveDown')}
            title={t('admin.moveDown')}
          >
            <svg
              viewBox="0 0 24 24"
              class="h-4 w-4"
              fill="none"
              stroke="currentColor"
              stroke-width="2.5"
              stroke-linecap="round"
              stroke-linejoin="round"><path d="m6 9 6 6 6-6" /></svg
            >
          </button>
        </div>
        <input
          type="text"
          bind:value={cat.name}
          maxlength="50"
          onblur={() => rename(cat)}
          onkeydown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
          class="border-line bg-surface focus:border-accent min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm outline-none"
        />
        <span class="shrink-0 font-mono text-xs text-zinc-500">/{cat.slug}</span>
        <span
          class="shrink-0 text-xs text-zinc-500 tabular-nums"
          title={t('admin.videosInCategory')}
        >
          {t('admin.nVideos', { n: cat.videoCount ?? 0 })}
        </span>
        <button
          onclick={() => remove(cat)}
          class="shrink-0 rounded-lg px-2 py-1 text-sm text-red-400 hover:bg-red-500/10"
          aria-label={t('common.delete')}
          title={t('common.delete')}
        >
          <svg
            viewBox="0 0 24 24"
            class="h-4 w-4"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            ><path
              d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m-8 0v13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V7"
            /></svg
          >
        </button>
      </li>
    {/each}
  </ul>
{/if}
