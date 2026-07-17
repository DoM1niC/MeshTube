<script lang="ts">
  import { resolveUrl } from '$lib/api';

  // Kanal-Avatar mit optionalem rotem Live-Ring + „LIVE"-Pille (YouTube-Stil).
  let {
    avatarUrl,
    name,
    live = false,
    size = 'h-9 w-9',
    initialClass = 'text-xs',
    pill = true,
  }: {
    avatarUrl: string | null;
    name: string;
    live?: boolean;
    /** Tailwind-Größenklassen für den Avatar (z. B. „h-9 w-9") */
    size?: string;
    initialClass?: string;
    /** „LIVE"-Pille unter dem Avatar zeigen (bei winzigen Avataren aus → nur Ring) */
    pill?: boolean;
  } = $props();
</script>

<span class="relative inline-block shrink-0 {size}">
  <span
    class="block h-full w-full overflow-hidden rounded-full {live ? 'ring-2 ring-red-500' : ''}"
  >
    {#if avatarUrl}
      <img src={resolveUrl(avatarUrl)} alt={name} class="h-full w-full object-cover" />
    {:else}
      <span
        class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 font-bold text-white {initialClass}"
      >
        {name.slice(0, 1).toUpperCase()}
      </span>
    {/if}
  </span>
  {#if live && pill}
    <span
      class="absolute -bottom-1.5 left-1/2 -translate-x-1/2 rounded bg-red-600 px-1 py-px text-[8px] leading-none font-bold tracking-wide text-white uppercase"
    >
      Live
    </span>
  {/if}
</span>
