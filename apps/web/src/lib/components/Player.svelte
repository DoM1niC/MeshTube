<script lang="ts">
  import { onMount } from 'svelte';

  let { src, poster = null }: { src: string; poster?: string | null } = $props();

  let videoEl: HTMLVideoElement | undefined = $state();

  onMount(() => {
    let hls: import('hls.js').default | null = null;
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
        hls.loadSource(src);
        hls.attachMedia(videoEl);
      }
    })();
    return () => hls?.destroy();
  });
</script>

<video
  bind:this={videoEl}
  controls
  playsinline
  poster={poster ?? undefined}
  class="h-full w-full rounded-2xl bg-black"
></video>
