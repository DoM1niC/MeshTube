<script lang="ts">
  import { onMount } from 'svelte';
  import type { HealthResponse } from '@meshtube/shared';

  let health = $state<HealthResponse | null>(null);
  let healthError = $state(false);

  onMount(async () => {
    try {
      const res = await fetch('/api/v1/healthz');
      health = (await res.json()) as HealthResponse;
    } catch {
      healthError = true;
    }
  });
</script>

<svelte:head>
  <title>MeshTube</title>
  <meta name="description" content="MeshTube — dezentrale Videoplattform" />
</svelte:head>

<section
  class="border-line from-surface-2 to-surface mb-8 rounded-2xl border bg-gradient-to-br p-6"
>
  <h1 class="mb-1 text-2xl font-bold">Willkommen bei MeshTube</h1>
  <p class="mb-4 text-sm text-zinc-400">
    Phase 0 — Grundgerüst läuft. Videos, Shorts und Föderation folgen in den nächsten Phasen.
  </p>
  <div class="flex flex-wrap gap-2 text-xs">
    {#if healthError}
      <span class="rounded-full bg-red-500/15 px-3 py-1 font-medium text-red-400">
        ● API nicht erreichbar
      </span>
    {:else if health}
      <span
        class="rounded-full px-3 py-1 font-medium {health.status === 'ok'
          ? 'bg-emerald-500/15 text-emerald-400'
          : 'bg-amber-500/15 text-amber-400'}"
      >
        ● API {health.status === 'ok' ? 'ok' : 'eingeschränkt'}
      </span>
      <span
        class="rounded-full px-3 py-1 font-medium {health.db
          ? 'bg-emerald-500/15 text-emerald-400'
          : 'bg-red-500/15 text-red-400'}"
      >
        ● Datenbank {health.db ? 'ok' : 'Fehler'}
      </span>
      <span
        class="rounded-full px-3 py-1 font-medium {health.redis
          ? 'bg-emerald-500/15 text-emerald-400'
          : 'bg-red-500/15 text-red-400'}"
      >
        ● Redis {health.redis ? 'ok' : 'Fehler'}
      </span>
    {:else}
      <span class="rounded-full bg-zinc-500/15 px-3 py-1 font-medium text-zinc-400">
        ● Prüfe API …
      </span>
    {/if}
  </div>
</section>

<!-- Platzhalter-Grid, ab Phase 2/4 kommen hier echte Videos rein -->
<div class="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
  {#each Array(12) as _, i (i)}
    <div>
      <div class="bg-surface-3 aspect-video animate-pulse rounded-xl"></div>
      <div class="mt-3 flex gap-3">
        <div class="bg-surface-3 h-9 w-9 shrink-0 animate-pulse rounded-full"></div>
        <div class="w-full space-y-2">
          <div class="bg-surface-3 h-3.5 w-4/5 animate-pulse rounded"></div>
          <div class="bg-surface-3 h-3 w-1/2 animate-pulse rounded"></div>
        </div>
      </div>
    </div>
  {/each}
</div>
