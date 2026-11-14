<script lang="ts">
  // Angaben EINES Videos der Upload-Warteschlange. Die Felder hängen direkt am
  // Eintrag im Modul (#lib/uploadQueue) — wer zwischen den Videos wechselt
  // oder die Seite verlässt, verliert nichts; gespeichert wird per PATCH erst
  // auf Knopfdruck (bis dahin bleibt der Entwurf privat).
  import { t } from '#lib/i18n/index.svelte.ts';
  import { categoryName } from '#lib/categories.ts';
  import type { VideoCategory } from '@meshtube/shared';
  import DateTimePicker from '#lib/components/DateTimePicker.svelte';
  import Select from '#lib/components/Select.svelte';
  import TagInput from '#lib/components/TagInput.svelte';
  import { formatBytes } from '#lib/format.ts';
  import { shortLimitText } from '#lib/shortLimit.ts';
  import { toast } from '#lib/ui.svelte.ts';
  import {
    applyToOtherUploads,
    isDirty,
    saveUploadDetails,
    type UploadEntry,
  } from '#lib/uploadQueue.svelte.ts';

  let {
    entry,
    categories,
    shortMaxSeconds,
    others,
  }: {
    entry: UploadEntry;
    categories: VideoCategory[];
    shortMaxSeconds: number | undefined;
    /** Anzahl der übrigen Videos in der Warteschlange („Auf alle übertragen") */
    others: number;
  } = $props();

  const saved = $derived(entry.savedJson !== null);
  const dirty = $derived(isDirty(entry));

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    await saveUploadDetails(entry.key);
  }

  function applyToAll() {
    const count = applyToOtherUploads(entry.key);
    if (count > 0) toast(t('upload.appliedToAll', { count }), 'success');
  }
</script>

<form onsubmit={submit} class="space-y-4">
  <p class="truncate text-xs text-zinc-500">
    {t('upload.editingFile', { name: entry.fileName, size: formatBytes(entry.size) })}
  </p>
  <label class="block">
    <span class="mb-1 block text-sm text-zinc-400">{t('common.title')}</span>
    <input
      type="text"
      bind:value={entry.details.title}
      required
      maxlength="120"
      class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
    />
  </label>
  <label class="block">
    <span class="mb-1 block text-sm text-zinc-400">{t('common.description')}</span>
    <textarea
      bind:value={entry.details.description}
      rows="5"
      maxlength="5000"
      class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
    ></textarea>
  </label>
  <div>
    <span class="mb-1 block text-sm text-zinc-400">{t('studio.tagsMax')}</span>
    <TagInput bind:tags={entry.details.tags} />
  </div>
  <label class="block max-w-xs">
    <span class="mb-1 block text-sm text-zinc-400">{t('studio.visibilityLabel')}</span>
    <Select
      bind:value={entry.details.visibility}
      options={[
        { value: 'public', label: t('studio.visibilityPublic') },
        { value: 'unlisted', label: t('studio.visibilityUnlistedLink') },
        { value: 'private', label: t('studio.visibilityPrivate') },
      ]}
    />
    <p class="mt-1 text-xs text-zinc-500">
      {t('upload.privateUntilSaved')}
    </p>
  </label>

  <label class="block max-w-xs">
    <span class="mb-1 block text-sm text-zinc-400">{t('studio.formatLabel')}</span>
    <Select
      bind:value={entry.details.shortPreference}
      options={[
        {
          value: 'auto',
          label: t('studio.formatAuto', { limit: shortLimitText(shortMaxSeconds) }),
        },
        { value: 'short', label: 'Short' },
        { value: 'video', label: t('studio.video') },
      ]}
    />
  </label>

  <label class="block max-w-xs">
    <span class="mb-1 block text-sm text-zinc-400">{t('studio.sensitiveLabel')}</span>
    <Select
      bind:value={entry.details.sensitiveType}
      options={[
        { value: '', label: t('studio.sensitiveNo') },
        { value: 'other', label: t('studio.sensitiveOther') },
        { value: 'violent', label: t('studio.sensitiveViolent') },
        { value: 'sexual', label: t('studio.sensitiveSexual') },
      ]}
    />
    <p class="mt-1 text-xs text-zinc-500">
      {t('studio.sensitiveHint')}
    </p>
  </label>

  {#if categories.length > 0}
    <label class="block max-w-xs">
      <span class="mb-1 block text-sm text-zinc-400">{t('common.category')}</span>
      <Select
        bind:value={entry.details.categoryId}
        options={categories.map((category) => ({
          value: category.id,
          label: categoryName(category),
        }))}
        placeholder={t('studio.noCategory')}
      />
    </label>
  {/if}

  {#if entry.details.visibility === 'public'}
    <div class="border-line bg-surface-2 max-w-md rounded-xl border p-4">
      <label class="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          bind:checked={entry.details.scheduleEnabled}
          class="accent-accent h-4 w-4"
        />
        {t('studio.schedule')}
      </label>
      {#if entry.details.scheduleEnabled}
        <div class="mt-3">
          <DateTimePicker bind:value={entry.details.scheduleValue} />
        </div>
        <p class="mt-2 text-xs text-zinc-500">
          {t('upload.scheduleHint')}
        </p>
      {/if}
    </div>
  {/if}

  {#if entry.saveFailed}
    <p class="rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400" role="alert">
      {entry.scheduleIssue
        ? t(entry.scheduleIssue === 'past' ? 'studio.schedulePast' : 'studio.schedulePickDate')
        : (entry.saveError ?? t('studio.saveFailed'))}
    </p>
  {/if}
  {#if saved && !dirty}
    <p class="rounded-lg bg-emerald-500/15 px-4 py-3 text-sm text-emerald-400" role="status">
      {t('upload.savedHint')}
      <a href="/studio" class="font-semibold underline">{t('upload.toStudio')}</a>
    </p>
  {/if}
  {#if !entry.videoId && entry.phase === 'preparing'}
    <p class="text-xs text-zinc-500">{t('upload.draftPending')}</p>
  {/if}

  <!-- Speichern bleibt auch nach dem Erfolg verfügbar (Nachkorrekturen) -->
  <div class="flex flex-wrap items-center gap-2">
    <button
      type="submit"
      disabled={entry.saving || !entry.videoId}
      class="bg-accent hover:bg-accent-hover rounded-lg px-6 py-2.5 text-sm font-semibold text-white transition active:scale-[0.98] disabled:opacity-50 motion-reduce:transition-none"
    >
      {entry.saving
        ? t('studio.saving')
        : !saved
          ? t('upload.saveDetails')
          : dirty
            ? t('upload.saveChanges')
            : t('upload.saveAgain')}
    </button>
    {#if others > 0}
      <button
        type="button"
        onclick={applyToAll}
        class="border-line hover:bg-surface-3 rounded-lg border px-4 py-2.5 text-sm font-semibold transition active:scale-[0.98] motion-reduce:transition-none"
      >
        {t('upload.applyToAll')}
      </button>
    {/if}
    {#if entry.phase === 'done' && entry.videoId}
      <a
        href="/studio/videos/{entry.videoId}"
        class="text-accent-text ml-auto text-sm font-medium hover:underline"
      >
        {t('upload.editInStudio')}
      </a>
    {/if}
  </div>
  {#if others > 0}
    <p class="text-xs text-zinc-500">{t('upload.applyToAllHint')}</p>
  {/if}
</form>
