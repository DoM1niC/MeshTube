<script lang="ts">
  // Video-Editor (YT-Studio-Stil): Zuschneiden über den Runner + Kapitel-Editor.
  // Kapitel werden als Timecode-Zeilen in der Beschreibung gespeichert — genau
  // das Format, das Player und Föderation bereits verstehen.
  import { apiFetch, resolveUrl } from '$lib/api';
  import { invalidateAll } from '$app/navigation';
  import { chapterAt, parseChaptersFromDescription, type Chapter } from '$lib/chapters';
  import Player from '$lib/components/Player.svelte';
  import TrimBar from '$lib/components/TrimBar.svelte';
  import { formatDuration } from '$lib/format';
  import { confirmDialog, toast } from '$lib/ui.svelte';
  import { instanceName } from '$lib/instance.svelte';

  let { data } = $props();

  const duration = $derived(data.video.durationSeconds ?? 0);
  let playerTime = $state(0);
  let playerRef = $state<{ seek: (seconds: number) => void }>();

  // ── Zuschneiden ────────────────────────────────────────────────────
  let trimStart = $state(0);
  let trimEnd = $state(0);
  let trimBusy = $state(false);
  $effect(() => {
    void data.video.id;
    trimStart = 0;
    trimEnd = data.video.durationSeconds ?? 0;
  });
  const trimChanged = $derived(trimStart > 0.25 || trimEnd < duration - 0.25);

  async function applyTrim() {
    const removed = duration - (trimEnd - trimStart);
    const ok = await confirmDialog({
      title: 'Video zuschneiden?',
      message: `Das Video wird auf ${formatDuration(trimEnd - trimStart)} gekürzt (${formatDuration(removed)} entfernt) und neu verarbeitet. Während der Verarbeitung ist es nicht abspielbar. Das lässt sich nicht rückgängig machen.`,
      confirmLabel: 'Zuschneiden',
      danger: true,
    });
    if (!ok || trimBusy) return;
    trimBusy = true;
    try {
      const res = await apiFetch(`/api/v1/videos/${data.video.id}/trim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ startSeconds: trimStart, endSeconds: trimEnd }),
      });
      if (res.ok) {
        toast('Zuschnitt gestartet — der Runner verarbeitet das Video neu.', 'success');
        await invalidateAll();
      } else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? 'Zuschnitt konnte nicht gestartet werden.', 'error');
      }
    } finally {
      trimBusy = false;
    }
  }

  // ── Kapitel-Editor ─────────────────────────────────────────────────
  // Beschreibung = freier Text + optionaler Kapitel-Block (Timecode-Zeilen).
  const TIMECODE_LINE = /^\s*[-–•·]?\s*\(?(\d{1,2}(?::\d{1,2}){1,2})\)?\s*[-–—:·|]?\s+\S.*$/;

  function stripChapterLines(description: string): string {
    return description
      .split(/\r?\n/)
      .filter((line) => !TIMECODE_LINE.test(line))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  function toTimestamp(seconds: number): string {
    const s = Math.max(0, Math.round(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
      : `${m}:${String(sec).padStart(2, '0')}`;
  }

  let chapters = $state<Chapter[]>([]);
  let chapterTitle = $state('');
  let chaptersSaving = $state(false);
  $effect(() => {
    void data.video.id;
    chapters = parseChaptersFromDescription(data.video.description, data.video.durationSeconds);
  });
  const currentChapter = $derived(chapterAt(chapters, playerTime));

  function addChapter() {
    const title = chapterTitle.trim();
    if (!title) return;
    const startAt = chapters.length === 0 ? 0 : Math.round(playerTime);
    if (chapters.some((c) => Math.abs(c.start - startAt) < 1)) {
      toast('An dieser Stelle gibt es schon ein Kapitel.', 'error');
      return;
    }
    chapters = [...chapters, { start: startAt, title }].sort((a, b) => a.start - b.start);
    chapterTitle = '';
  }
  function removeChapter(chapter: Chapter) {
    chapters = chapters.filter((c) => c !== chapter);
  }

  async function saveChapters() {
    if (chaptersSaving) return;
    if (chapters.length === 1) {
      toast('Mindestens zwei Kapitel nötig (das erste beginnt bei 0:00).', 'error');
      return;
    }
    chaptersSaving = true;
    try {
      const base = stripChapterLines(data.video.description);
      const block = chapters.map((c) => `${toTimestamp(c.start)} ${c.title}`).join('\n');
      const description =
        chapters.length === 0 ? base : base === '' ? block : `${base}\n\n${block}`;
      const res = await apiFetch(`/api/v1/videos/${data.video.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description }),
      });
      if (res.ok) {
        toast('Kapitel gespeichert.', 'success');
        await invalidateAll();
      } else {
        toast('Kapitel konnten nicht gespeichert werden.', 'error');
      }
    } finally {
      chaptersSaving = false;
    }
  }
</script>

<svelte:head>
  <title>Editor — {instanceName()} Studio</title>
</svelte:head>

{#if data.video.status !== 'ready' || !data.video.hlsUrl}
  <div class="border-line bg-surface-2 rounded-2xl border p-8 text-center text-sm text-zinc-400">
    {data.video.status === 'failed'
      ? 'Die Verarbeitung ist fehlgeschlagen — der Editor ist nicht verfügbar.'
      : 'Das Video wird gerade verarbeitet. Der Editor ist verfügbar, sobald es fertig ist.'}
  </div>
{:else}
  <!-- Shorts: kein Kapitel-Panel (Kapitel ergeben bei Stories keinen Sinn),
       dafür den 9:16-Player in der Höhe begrenzen statt die Seite zu sprengen -->
  <div
    class="grid grid-cols-1 gap-8 {data.video.isShort ? '' : 'lg:grid-cols-[minmax(0,1fr)_340px]'}"
  >
    <div class="min-w-0 space-y-6">
      <div
        class="overflow-hidden rounded-2xl {data.video.isShort
          ? 'mx-auto w-full max-w-[calc((100dvh-18rem)*9/16)]'
          : ''}"
      >
        <Player
          bind:this={playerRef}
          src={resolveUrl(data.video.hlsUrl)}
          poster={resolveUrl(data.video.thumbnailUrl)}
          showTheaterButton={false}
          portrait={data.video.isShort}
          mediaSession={false}
          {chapters}
          bind:currentTime={playerTime}
        />
      </div>

      <!-- Zuschneiden -->
      <section class="border-line bg-surface-2 rounded-2xl border p-4 sm:p-5">
        <h2 class="flex items-center gap-2 font-semibold">
          <svg
            class="h-5 w-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
          >
            <circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" />
            <path stroke-linecap="round" d="M8.1 8.1 20 20M8.1 15.9 20 4" />
          </svg>
          Video schneiden
        </h2>
        <p class="mt-1 mb-4 text-xs text-zinc-500">
          Alles außerhalb des markierten Bereichs wird entfernt. Der Runner schneidet das Original
          und erstellt alle Qualitätsstufen neu.
        </p>
        <TrimBar
          {duration}
          bind:start={trimStart}
          bind:end={trimEnd}
          currentTime={playerTime}
          onSeek={(t) => playerRef?.seek(t)}
        />
        <button
          type="button"
          onclick={applyTrim}
          disabled={!trimChanged || trimBusy}
          class="bg-accent hover:bg-accent-hover mt-4 w-full rounded-lg px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50 sm:w-auto sm:py-2"
        >
          {trimBusy ? 'Startet …' : 'Zuschneiden anwenden'}
        </button>
      </section>
    </div>

    <!-- Kapitel (nur normale Videos — Shorts zählen als Story, ohne Kapitel) -->
    {#if !data.video.isShort}
      <aside
        class="border-line bg-surface-2 h-fit rounded-2xl border p-4 sm:p-5 lg:sticky lg:top-4"
      >
        <h2 class="font-semibold">Kapitel</h2>
        <p class="mt-1 text-xs text-zinc-500">
          Werden als Timecodes in der Beschreibung gespeichert und im Player als Marker + Tooltip
          angezeigt. Das erste Kapitel beginnt automatisch bei 0:00.
        </p>

        {#if chapters.length > 0}
          <ul class="mt-4 space-y-1.5">
            {#each chapters as chapter (chapter.start + chapter.title)}
              <li
                class="group flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm {currentChapter ===
                chapter
                  ? 'bg-surface-3'
                  : 'hover:bg-surface-3'}"
              >
                <button
                  type="button"
                  onclick={() => playerRef?.seek(chapter.start)}
                  class="flex min-w-0 flex-1 items-center gap-2 text-left"
                  title="Zu {toTimestamp(chapter.start)} springen"
                >
                  <span class="text-accent w-14 shrink-0 font-mono text-xs">
                    {toTimestamp(chapter.start)}
                  </span>
                  <span class="min-w-0 flex-1 truncate">{chapter.title}</span>
                </button>
                <button
                  type="button"
                  onclick={() => removeChapter(chapter)}
                  aria-label="Kapitel entfernen"
                  class="shrink-0 rounded p-1 text-zinc-500 opacity-0 transition-opacity group-hover:opacity-100 hover:text-red-400 focus-visible:opacity-100"
                >
                  <svg
                    class="h-4 w-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
                  </svg>
                </button>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="mt-4 text-sm text-zinc-500">Noch keine Kapitel.</p>
        {/if}

        <div class="mt-4 flex gap-2">
          <input
            type="text"
            bind:value={chapterTitle}
            maxlength="100"
            placeholder={chapters.length === 0
              ? 'Erstes Kapitel (startet 0:00)'
              : `Kapitel bei ${toTimestamp(playerTime)}`}
            onkeydown={(e) => e.key === 'Enter' && addChapter()}
            class="border-line bg-surface focus:border-accent min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm outline-none"
          />
          <button
            type="button"
            onclick={addChapter}
            disabled={chapterTitle.trim() === ''}
            class="border-line hover:bg-surface-3 shrink-0 rounded-lg border px-3 py-2 text-sm font-medium disabled:opacity-50"
          >
            Hinzufügen
          </button>
        </div>
        <p class="mt-1.5 text-[11px] text-zinc-500">
          Tipp: Spiel das Video bis zur gewünschten Stelle und füge das Kapitel dort hinzu.
        </p>

        <button
          type="button"
          onclick={saveChapters}
          disabled={chaptersSaving}
          class="bg-accent hover:bg-accent-hover mt-4 w-full rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {chaptersSaving ? 'Speichert …' : 'Kapitel speichern'}
        </button>
      </aside>
    {/if}
  </div>
{/if}
