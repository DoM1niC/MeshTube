<script lang="ts">
  import { apiFetch } from '$lib/api';
  import { invalidateAll } from '$app/navigation';
  import { formatRelativeTime } from '$lib/format';
  import { confirmDialog, toast } from '$lib/ui.svelte';
  import type { AdminRunner, FailedVideo } from './+page';

  let { data } = $props();

  let showForm = $state(false);
  let newName = $state('');
  let creating = $state(false);
  let newRunner = $state<{ id: string; name: string; token: string } | null>(null);

  // Status alle 10 s aktualisieren
  $effect(() => {
    const timer = setInterval(() => void invalidateAll(), 10000);
    return () => clearInterval(timer);
  });

  async function createRunner(event: SubmitEvent) {
    event.preventDefault();
    creating = true;
    const res = await apiFetch('/api/v1/admin/runners', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName }),
    });
    creating = false;
    if (res.ok) {
      newRunner = (await res.json()) as { id: string; name: string; token: string };
      newName = '';
      showForm = false;
      toast('Runner registriert.', 'success');
      await invalidateAll();
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Registrierung fehlgeschlagen.', 'error');
    }
  }

  async function copyToken() {
    if (!newRunner) return;
    await navigator.clipboard.writeText(newRunner.token);
    toast('Token kopiert.', 'success');
  }

  async function deleteRunner(runner: AdminRunner) {
    const ok = await confirmDialog({
      title: 'Runner entfernen?',
      message: `„${runner.name}" wird entfernt — der zugehörige Token wird ungültig.`,
      confirmLabel: 'Entfernen',
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/admin/runners/${runner.id}`, { method: 'DELETE' });
    if (res.ok) {
      toast('Runner entfernt.', 'success');
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Entfernen fehlgeschlagen.', 'error');
    }
    await invalidateAll();
  }

  async function retryVideo(video: FailedVideo) {
    const res = await apiFetch(`/api/v1/admin/videos/${video.id}/retry`, { method: 'POST' });
    if (res.ok) {
      toast('Erneut in die Warteschlange gestellt.', 'success');
      await invalidateAll();
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Neustart fehlgeschlagen.', 'error');
    }
  }
</script>

<svelte:head>
  <title>Admin: Runner — MeshTube</title>
</svelte:head>

<div class="mb-4 flex items-center justify-between">
  <p class="text-sm text-zinc-400">
    Runner übernehmen die Videoverarbeitung (Transkodierung, Thumbnails).
  </p>
  <button
    onclick={() => (showForm = !showForm)}
    class="bg-accent hover:bg-accent-hover rounded-full px-4 py-1.5 text-sm font-semibold text-white"
  >
    + Runner registrieren
  </button>
</div>

{#if showForm}
  <form
    onsubmit={createRunner}
    class="border-line bg-surface-2/50 mb-4 flex items-end gap-3 rounded-2xl border p-4"
  >
    <label class="block grow">
      <span class="mb-1 block text-sm text-zinc-400">Name</span>
      <input
        type="text"
        bind:value={newName}
        required
        maxlength="64"
        placeholder="z. B. runner-01"
        class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
      />
    </label>
    <button
      type="submit"
      disabled={creating}
      class="bg-accent hover:bg-accent-hover rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
    >
      {creating ? 'Registriert …' : 'Registrieren'}
    </button>
  </form>
{/if}

{#if newRunner}
  <div class="mb-4 space-y-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4">
    <p class="text-sm font-semibold text-amber-400">
      Token für „{newRunner.name}" — wird NUR EINMAL angezeigt. Jetzt kopieren und sicher
      aufbewahren!
    </p>
    <div class="flex items-center gap-2">
      <code class="bg-surface-3 block grow overflow-x-auto rounded-lg px-3 py-2 text-sm">
        {newRunner.token}
      </code>
      <button
        onclick={() => void copyToken()}
        class="bg-accent hover:bg-accent-hover shrink-0 rounded-lg px-3 py-2 text-sm font-semibold text-white"
      >
        Kopieren
      </button>
    </div>
    <div>
      <p class="mb-1 text-xs text-zinc-400">Startkommando für den Runner:</p>
      <code class="bg-surface-3 block overflow-x-auto rounded-lg px-3 py-2 text-xs">
        SERVER_URL=http://localhost:3000 RUNNER_TOKEN={newRunner.token} pnpm --filter @meshtube/runner
        start
      </code>
    </div>
  </div>
{/if}

{#if data.runners.length === 0}
  <div class="border-line rounded-2xl border border-dashed p-12 text-center text-zinc-400">
    <p class="mb-2 font-medium">Noch keine Runner</p>
    <p class="text-sm">Registriere einen Runner, damit Videos verarbeitet werden können.</p>
  </div>
{:else}
  <!-- Mobile: Karten-Liste statt horizontal scrollender Tabelle -->
  <div class="space-y-2 md:hidden">
    {#each data.runners as runner (runner.id)}
      <div class="border-line bg-surface-2/40 rounded-xl border p-3">
        <div class="flex items-center justify-between gap-3">
          <p class="truncate text-sm font-medium">{runner.name}</p>
          {#if runner.online}
            <span class="inline-flex shrink-0 items-center gap-1.5 text-xs text-emerald-400">
              <span class="inline-block h-2 w-2 rounded-full bg-emerald-500"></span>
              Online
            </span>
          {:else}
            <span class="inline-flex shrink-0 items-center gap-1.5 text-xs text-zinc-500">
              <span class="inline-block h-2 w-2 rounded-full bg-zinc-500"></span>
              Offline
            </span>
          {/if}
        </div>
        <p class="mt-1 text-xs text-zinc-500">
          Zuletzt gesehen: {runner.lastSeenAt === null
            ? 'nie'
            : formatRelativeTime(runner.lastSeenAt)}
        </p>
        {#if runner.currentJob}
          <p class="mt-1 text-xs text-zinc-400">
            Job:
            <code class="bg-surface-3 rounded px-1.5 py-0.5 text-xs">
              {runner.currentJob.videoId.slice(0, 8)}…
            </code>
            {runner.currentJob.progress} %
          </p>
        {/if}
        <button
          onclick={() => void deleteRunner(runner)}
          class="mt-2 text-sm font-medium text-red-400"
        >
          Entfernen
        </button>
      </div>
    {/each}
  </div>

  <!-- Desktop/Tablet: Tabelle -->
  <div class="border-line hidden overflow-x-auto rounded-xl border md:block">
    <table class="w-full min-w-[640px] text-left text-sm">
      <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
        <tr>
          <th class="px-4 py-3">Name</th>
          <th class="px-4 py-3">Status</th>
          <th class="px-4 py-3">Zuletzt gesehen</th>
          <th class="px-4 py-3">Aktueller Job</th>
          <th class="px-4 py-3 text-right">Aktionen</th>
        </tr>
      </thead>
      <tbody class="divide-line divide-y">
        {#each data.runners as runner (runner.id)}
          <tr class="hover:bg-surface-2/50">
            <td class="px-4 py-3 font-medium">{runner.name}</td>
            <td class="px-4 py-3">
              {#if runner.online}
                <span class="inline-flex items-center gap-1.5 text-emerald-400">
                  <span class="inline-block h-2 w-2 rounded-full bg-emerald-500"></span>
                  Online
                </span>
              {:else}
                <span class="inline-flex items-center gap-1.5 text-zinc-500">
                  <span class="inline-block h-2 w-2 rounded-full bg-zinc-500"></span>
                  Offline
                </span>
              {/if}
            </td>
            <td class="px-4 py-3 text-zinc-400">
              {runner.lastSeenAt === null ? 'nie' : formatRelativeTime(runner.lastSeenAt)}
            </td>
            <td class="px-4 py-3 text-zinc-400">
              {#if runner.currentJob}
                <code class="bg-surface-3 rounded px-1.5 py-0.5 text-xs">
                  {runner.currentJob.videoId.slice(0, 8)}…
                </code>
                {runner.currentJob.progress} %
              {:else}
                —
              {/if}
            </td>
            <td class="px-4 py-3 text-right whitespace-nowrap">
              <button
                onclick={() => void deleteRunner(runner)}
                class="text-sm text-red-400 hover:underline"
              >
                Entfernen
              </button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
{/if}

{#if data.failed.length > 0}
  <div class="mt-8">
    <h2 class="mb-1 text-lg font-semibold">Fehlgeschlagene Verarbeitungen</h2>
    <p class="mb-3 text-sm text-zinc-400">
      Nach 3 Versuchen abgebrochen — hier lässt sich die Verarbeitung erneut anstoßen.
    </p>
    <!-- Mobile: Karten-Liste statt horizontal scrollender Tabelle -->
    <div class="space-y-2 md:hidden">
      {#each data.failed as video (video.id)}
        <div class="border-line bg-surface-2/40 rounded-xl border p-3">
          <p class="line-clamp-2 text-sm font-medium">{video.title}</p>
          <p class="mt-1 text-xs text-zinc-500">
            @{video.channel.handle} · {video.importedFrom ? 'Import' : 'Upload'}{video.isShort
              ? ' · Short'
              : ''}
          </p>
          <button
            onclick={() => void retryVideo(video)}
            class="text-accent mt-2 text-sm font-medium"
          >
            Erneut versuchen
          </button>
        </div>
      {/each}
    </div>

    <!-- Desktop/Tablet: Tabelle -->
    <div class="border-line hidden overflow-x-auto rounded-xl border md:block">
      <table class="w-full min-w-[640px] text-left text-sm">
        <thead class="bg-surface-2 text-xs text-zinc-400 uppercase">
          <tr>
            <th class="px-4 py-3">Titel</th>
            <th class="px-4 py-3">Kanal</th>
            <th class="px-4 py-3">Typ</th>
            <th class="px-4 py-3 text-right">Aktionen</th>
          </tr>
        </thead>
        <tbody class="divide-line divide-y">
          {#each data.failed as video (video.id)}
            <tr class="hover:bg-surface-2/50">
              <td class="max-w-xs truncate px-4 py-3 font-medium">{video.title}</td>
              <td class="px-4 py-3 text-zinc-400">@{video.channel.handle}</td>
              <td class="px-4 py-3 text-zinc-400">
                {video.importedFrom ? 'Import' : 'Upload'}{video.isShort ? ' · Short' : ''}
              </td>
              <td class="px-4 py-3 text-right whitespace-nowrap">
                <button
                  onclick={() => void retryVideo(video)}
                  class="text-accent text-sm font-medium hover:underline"
                >
                  Erneut versuchen
                </button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  </div>
{/if}
