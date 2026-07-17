<script lang="ts">
  import { onMount } from 'svelte';
  import type HlsType from 'hls.js';

  let {
    src,
    poster = null,
    onFirstPlay,
  }: { src: string; poster?: string | null; onFirstPlay?: () => void } = $props();

  let videoEl: HTMLVideoElement | undefined = $state();

  let hls: HlsType | null = null;
  // Verfügbare Qualitätsstufen (nur hls.js, Safari spielt HLS nativ ohne Selector)
  let levels = $state<{ height: number }[]>([]);
  let selectedLevel = $state(-1);
  let playbackRate = $state(1);
  let firedFirstPlay = false;

  const playbackRates = [0.5, 0.75, 1, 1.25, 1.5, 2];

  function handlePlay() {
    if (firedFirstPlay) return;
    firedFirstPlay = true;
    onFirstPlay?.();
  }

  onMount(() => {
    void (async () => {
      if (!videoEl) return;
      // Safari kann HLS nativ, überall sonst übernimmt hls.js
      if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
        videoEl.src = src;
        return;
      }
      const Hls = (await import('hls.js')).default;
      if (Hls.isSupported()) {
        hls = new Hls();
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          levels = (hls?.levels ?? []).map((l) => ({ height: l.height }));
        });
        hls.loadSource(src);
        hls.attachMedia(videoEl);
      }
    })();
    return () => hls?.destroy();
  });
</script>

<div>
  <video
    bind:this={videoEl}
    controls
    playsinline
    poster={poster ?? undefined}
    onplay={handlePlay}
    class="aspect-video w-full rounded-2xl bg-black"
  ></video>

  <div class="mt-1.5 flex items-center justify-end gap-4 text-xs text-zinc-400">
    <label class="flex items-center gap-1.5">
      Geschwindigkeit
      <select
        bind:value={playbackRate}
        onchange={() => {
          if (videoEl) videoEl.playbackRate = playbackRate;
        }}
        class="border-line bg-surface-2 rounded-md border px-1.5 py-0.5 text-xs outline-none"
      >
        {#each playbackRates as rate (rate)}
          <option value={rate}>{rate === 1 ? 'Normal' : `${rate}×`}</option>
        {/each}
      </select>
    </label>
    {#if levels.length > 0}
      <label class="flex items-center gap-1.5">
        Qualität
        <select
          bind:value={selectedLevel}
          onchange={() => {
            if (hls) hls.currentLevel = selectedLevel;
          }}
          class="border-line bg-surface-2 rounded-md border px-1.5 py-0.5 text-xs outline-none"
        >
          <option value={-1}>Auto</option>
          {#each levels as level, i (i)}
            <option value={i}>{level.height}p</option>
          {/each}
        </select>
      </label>
    {/if}
  </div>
</div>
