<script lang="ts">
  // Studio-Videobereich (YT-Studio-Stil): Kopf + Tabs, die Unterseiten
  // (Details / Editor / Short erstellen) teilen sich den Video-Load.
  import { page } from '$app/state';

  let { data, children } = $props();

  const tabs = $derived([
    { href: `/studio/videos/${data.video.id}`, label: 'Details' },
    { href: `/studio/videos/${data.video.id}/editor`, label: 'Editor' },
    ...(data.video.isShort
      ? []
      : [{ href: `/studio/videos/${data.video.id}/short`, label: 'Short erstellen' }]),
  ]);
  const isActive = (href: string) => page.url.pathname === href;
</script>

<div class="mx-auto max-w-6xl">
  <a href="/studio" class="mb-3 inline-block text-sm text-zinc-400 hover:underline">← Studio</a>
  <div class="flex flex-wrap items-end justify-between gap-3">
    <div class="min-w-0">
      <h1 class="text-2xl font-bold">Videodetails</h1>
      <p class="mt-0.5 truncate text-sm text-zinc-500">{data.video.title}</p>
    </div>
    <nav class="border-line flex overflow-hidden rounded-lg border text-sm">
      {#each tabs as tab (tab.href)}
        <a
          href={tab.href}
          class="border-line px-4 py-2 font-medium transition-colors not-first:border-l {isActive(
            tab.href,
          )
            ? 'bg-accent text-white'
            : 'hover:bg-surface-2'}"
        >
          {tab.label}
        </a>
      {/each}
    </nav>
  </div>

  <div class="mt-6">
    {@render children()}
  </div>
</div>
