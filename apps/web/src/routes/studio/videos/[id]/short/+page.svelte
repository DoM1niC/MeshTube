<script lang="ts">
  // Short aus Video erstellen (YT-Studio „Clips"): Bereich wählen, 9:16-Ausschnitt
  // positionieren — der Runner schneidet, croppt und transkodiert ein NEUES Short.
  import { apiFetch, resolveUrl } from '$lib/api';
  import { goto } from '$app/navigation';
  import Player from '$lib/components/Player.svelte';
  import TrimBar from '$lib/components/TrimBar.svelte';
  import { formatDuration } from '$lib/format';
  import { toast } from '$lib/ui.svelte';
  import { instanceName } from '$lib/instance.svelte';

  let { data } = $props();

  // Obergrenze der Short-Länge (Server erzwingt den echten Instanz-Wert)
  const SHORT_MAX_SECONDS = 180;

  const duration = $derived(data.video.durationSeconds ?? 0);
  let playerTime = $state(0);
  let playerRef = $state<{ seek: (seconds: number) => void }>();
  let start = $state(0);
  let end = $state(0);
  let cropX = $state(0.5);
  let title = $state('');
  let creating = $state(false);

  $effect(() => {
    void data.video.id;
    start = 0;
    end = Math.min(duration, 60);
    cropX = 0.5;
    title = `${data.video.title} (Short)`;
  });

  // 9:16-Rahmen über der Vorschau: Breite aus der gemessenen Player-Fläche
  let frameW = $state(0);
  let frameH = $state(0);
  const overlayWidth = $derived(frameH > 0 ? Math.min(frameW, (frameH * 9) / 16) : 0);
  const overlayLeft = $derived(Math.max(0, (frameW - overlayWidth) * cropX));

  async function createShort() {
    if (creating) return;
    creating = true;
    try {
      const res = await apiFetch(`/api/v1/videos/${data.video.id}/clip`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startSeconds: start,
          endSeconds: end,
          cropX,
          title: title.trim() || undefined,
        }),
      });
      const body = (await res.json().catch(() => null)) as {
        id?: string;
        error?: { message?: string };
      } | null;
      if (res.ok && body?.id) {
        toast(
          'Short wird erstellt — es erscheint privat im Studio, sobald es fertig ist.',
          'success',
        );
        await goto(`/studio/videos/${body.id}`);
      } else {
        toast(body?.error?.message ?? 'Short konnte nicht erstellt werden.', 'error');
      }
    } finally {
      creating = false;
    }
  }
</script>

<svelte:head>
  <title>Short erstellen — {instanceName()} Studio</title>
</svelte:head>

{#if data.video.status !== 'ready' || !data.video.hlsUrl}
  <div class="border-line bg-surface-2 rounded-2xl border p-8 text-center text-sm text-zinc-400">
    Das Video muss fertig verarbeitet sein, bevor du ein Short daraus erstellen kannst.
  </div>
{:else}
  <div class="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
    <div class="min-w-0 space-y-6">
      <div
        class="relative overflow-hidden rounded-2xl"
        bind:clientWidth={frameW}
        bind:clientHeight={frameH}
      >
        <Player
          bind:this={playerRef}
          src={resolveUrl(data.video.hlsUrl)}
          poster={resolveUrl(data.video.thumbnailUrl)}
          showTheaterButton={false}
          mediaSession={false}
          bind:currentTime={playerTime}
        />
        <!-- 9:16-Ausschnitt-Rahmen (nur Anzeige) -->
        {#if overlayWidth > 0 && overlayWidth < frameW - 4}
          <div
            class="border-accent pointer-events-none absolute inset-y-0 z-20 border-x-2 shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]"
            style="left: {overlayLeft}px; width: {overlayWidth}px"
          ></div>
        {/if}
      </div>

      <section class="border-line bg-surface-2 rounded-2xl border p-4 sm:p-5">
        <h2 class="font-semibold">Bereich wählen</h2>
        <p class="mt-1 mb-4 text-xs text-zinc-500">
          Höchstens {formatDuration(SHORT_MAX_SECONDS)} — typische Shorts sind unter einer Minute.
        </p>
        <TrimBar
          {duration}
          bind:start
          bind:end
          currentTime={playerTime}
          maxRange={SHORT_MAX_SECONDS}
          onSeek={(t) => playerRef?.seek(t)}
        />
      </section>
    </div>

    <aside
      class="border-line bg-surface-2 h-fit space-y-4 rounded-2xl border p-4 sm:p-5 lg:sticky lg:top-4"
    >
      <div>
        <h2 class="font-semibold">Short erstellen</h2>
        <p class="mt-1 text-xs text-zinc-500">
          Es entsteht ein eigenständiges Short (9:16). Es bleibt privat, bis du es veröffentlichst —
          das Original bleibt unverändert.
        </p>
      </div>

      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">Titel</span>
        <input
          type="text"
          bind:value={title}
          maxlength="120"
          class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
      </label>

      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">Bildausschnitt (horizontal)</span>
        <input type="range" min="0" max="1" step="0.01" bind:value={cropX} class="w-full" />
        <span class="text-xs text-zinc-500">
          {cropX < 0.34 ? 'Links' : cropX > 0.66 ? 'Rechts' : 'Mittig'} — der markierte Rahmen in der
          Vorschau zeigt den Ausschnitt.
        </span>
      </label>

      <div class="border-line rounded-lg border p-3 text-sm">
        <p class="flex justify-between">
          <span class="text-zinc-500">Länge</span>
          <span class="font-medium tabular-nums">{formatDuration(Math.max(0, end - start))}</span>
        </p>
        <p class="mt-1 flex justify-between">
          <span class="text-zinc-500">Bereich</span>
          <span class="font-medium tabular-nums">
            {formatDuration(start)} – {formatDuration(end)}
          </span>
        </p>
      </div>

      <button
        type="button"
        onclick={createShort}
        disabled={creating || end - start < 1}
        class="bg-accent hover:bg-accent-hover w-full rounded-lg px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
      >
        {creating ? 'Erstellt …' : 'Short erstellen'}
      </button>
    </aside>
  </div>
{/if}
