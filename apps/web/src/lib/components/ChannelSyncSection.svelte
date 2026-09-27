<script lang="ts">
  import { t } from '$lib/i18n/index.svelte';
  // Studio-Abschnitt „Synchronisation": ein Kanal zieht in Intervallen die
  // neuesten Videos/Shorts seiner Quelle (YouTube/Mastodon/…) nach. Dedup über
  // bereits importierte URLs; optionales Startdatum; An/Aus.
  import { onMount } from 'svelte';
  import { apiFetch } from '$lib/api';
  import { confirmDialog, toast } from '$lib/ui.svelte';

  let { channelId }: { channelId: string } = $props();

  interface SyncConfig {
    channelId: string;
    sourceUrl: string;
    source: 'ytdlp' | 'mastodon';
    enabled: boolean;
    syncMetadata: boolean;
    intervalMinutes: number;
    syncSince: number | null;
    contentKind: 'all' | 'videos' | 'shorts';
    maxVideos: number;
    lastSyncedAt: number | null;
    lastError: string | null;
    lastVideosQueued: number;
  }

  let loaded = $state(false);
  let existing = $state<SyncConfig | null>(null);

  // Formularfelder
  let url = $state('');
  let enabled = $state(true);
  let syncMetadata = $state(true);
  let intervalMinutes = $state(60);
  let sinceDate = $state(''); // "YYYY-MM-DD" oder leer
  // Was geholt wird — jederzeit umstellbar, gilt ab dem nächsten Lauf.
  let contentKind = $state<'all' | 'videos' | 'shorts'>('all');
  let unlimited = $state(true);
  let maxVideos = $state(50);

  let saving = $state(false);
  let running = $state(false);

  function msToDateInput(ms: number | null): string {
    if (ms == null) return '';
    return new Date(ms).toISOString().slice(0, 10);
  }
  function dateInputToMs(value: string): number | null {
    if (!value) return null;
    const ms = Date.parse(`${value}T00:00:00Z`);
    return Number.isNaN(ms) ? null : ms;
  }

  function applyConfig(c: SyncConfig | null) {
    existing = c;
    if (c) {
      url = c.sourceUrl;
      enabled = c.enabled;
      syncMetadata = c.syncMetadata;
      intervalMinutes = c.intervalMinutes;
      sinceDate = msToDateInput(c.syncSince);
      contentKind = c.contentKind;
      unlimited = c.maxVideos === 0;
      maxVideos = c.maxVideos > 0 ? c.maxVideos : 50;
    }
  }

  async function load() {
    const res = await apiFetch(`/api/v1/channels/${channelId}/sync`);
    if (res.ok) applyConfig((await res.json()) as SyncConfig | null);
    loaded = true;
  }
  // Erst im Browser laden: Beim SSR ist `/api/v1/…` eine relative URL, und
  // SvelteKit wirft dafür — ein DIREKTER Aufruf der Kanalseite (Neuladen,
  // Link) endete deshalb im Fehler, nur die Navigation aus dem Studio heraus
  // (client-seitig) funktionierte.
  onMount(() => {
    void load();
  });

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (saving || !url.trim()) return;
    saving = true;
    const res = await apiFetch(`/api/v1/channels/${channelId}/sync`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: url.trim(),
        enabled,
        syncMetadata,
        intervalMinutes: Number(intervalMinutes),
        syncSince: dateInputToMs(sinceDate),
        contentKind,
        maxVideos: unlimited ? 0 : Number(maxVideos),
      }),
    });
    saving = false;
    if (res.ok) {
      applyConfig((await res.json()) as SyncConfig);
      toast(t('studio.syncSaved'), 'success');
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Speichern fehlgeschlagen.', 'error');
    }
  }

  async function runNow() {
    if (running) return;
    running = true;
    const res = await apiFetch(`/api/v1/channels/${channelId}/sync/run`, { method: 'POST' });
    running = false;
    if (res.ok) {
      const body = (await res.json()) as { result: 'queued' | 'busy' | 'gone' };
      toast(
        body.result === 'queued'
          ? 'Sync gestartet — neue Videos werden geholt.'
          : body.result === 'busy'
            ? 'Es läuft bereits ein Sync für diesen Kanal.'
            : 'Kanal nicht gefunden.',
        body.result === 'queued' ? 'success' : 'info',
      );
      setTimeout(() => void load(), 1500);
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Sync konnte nicht gestartet werden.', 'error');
    }
  }

  async function remove() {
    const ok = await confirmDialog({
      title: 'Synchronisation entfernen?',
      message:
        'Der Kanal wird nicht mehr automatisch aktualisiert. Bereits importierte Videos bleiben erhalten.',
      confirmLabel: 'Entfernen',
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/channels/${channelId}/sync`, { method: 'DELETE' });
    if (res.ok) {
      existing = null;
      url = '';
      enabled = true;
      sinceDate = '';
      toast(t('studio.syncRemoved'), 'success');
    } else {
      toast(t('common.removeFailed'), 'error');
    }
  }
</script>

<section class="border-line bg-surface-2 mt-8 rounded-xl border p-4">
  <div class="flex items-center justify-between gap-3">
    <h2 class="text-lg font-bold">Synchronisation</h2>
    {#if existing?.enabled}
      <span class="rounded-full bg-green-500/15 px-2 py-0.5 text-xs font-medium text-green-400">
        Aktiv
      </span>
    {:else if existing}
      <span class="rounded-full bg-zinc-500/15 px-2 py-0.5 text-xs font-medium text-zinc-400">
        Pausiert
      </span>
    {/if}
  </div>
  <p class="mt-1 mb-3 text-sm text-zinc-400">
    Zieht in Intervallen automatisch die neuesten Videos/Shorts einer Quelle (YouTube-Kanal,
    Mastodon-Profil, …). Bereits importierte Videos werden nicht doppelt geladen.
  </p>

  {#if !loaded}
    <p class="text-sm text-zinc-500">Lädt …</p>
  {:else}
    <form onsubmit={save} class="space-y-3">
      <label class="block">
        <span class="mb-1 block text-sm font-medium">Quell-URL</span>
        <input
          type="url"
          bind:value={url}
          placeholder="https://www.youtube.com/@kanal  oder  https://mastodon.social/@profil"
          class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
        />
      </label>

      <div class="flex flex-wrap gap-4">
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={enabled} class="accent-accent h-4 w-4" />
          Sync aktiv
        </label>
        <label class="flex items-center gap-2 text-sm">
          Intervall
          <input
            type="number"
            min="60"
            max="10080"
            step="30"
            bind:value={intervalMinutes}
            class="border-line bg-surface focus:border-accent w-24 rounded-lg border px-2 py-1 text-sm outline-none"
          />
          Minuten
        </label>
      </div>

      <label class="flex items-start gap-2 text-sm">
        <input type="checkbox" bind:checked={syncMetadata} class="accent-accent mt-0.5 h-4 w-4" />
        <span>
          Kanal-Metadaten mitsynchronisieren
          <span class="mt-0.5 block text-xs text-zinc-500">
            Name, Beschreibung, Avatar und Banner werden bei jedem Lauf von der Quelle nachgezogen.
            Aus lassen, um eigene Anpassungen am Kanal zu behalten.
          </span>
        </span>
      </label>

      <div>
        <span class="mb-1 block text-sm font-medium">Was wird geholt?</span>
        <div class="flex flex-wrap gap-2">
          {#each [{ value: 'all', label: 'Alles' }, { value: 'videos', label: 'Nur Videos' }, { value: 'shorts', label: 'Nur Shorts' }] as option (option.value)}
            <button
              type="button"
              onclick={() => (contentKind = option.value as typeof contentKind)}
              class="rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors {contentKind ===
              option.value
                ? 'border-accent bg-accent/15 text-accent'
                : 'border-line hover:bg-surface-3'}"
            >
              {option.label}
            </button>
          {/each}
        </div>
        <span class="mt-1 block text-xs text-zinc-500">
          Gilt ab dem nächsten Lauf. Bei YouTube wird dafür der passende Kanal-Reiter gelesen, sonst
          entscheidet die Länge; bereits importierte Videos bleiben unberührt. „Jetzt
          synchronisieren" holt die fehlende Sorte sofort nach.
        </span>
      </div>

      <div class="flex flex-wrap items-end gap-4">
        <label class="block">
          <span class="mb-1 block text-sm font-medium">Startdatum (optional)</span>
          <input
            type="date"
            bind:value={sinceDate}
            class="border-line bg-surface focus:border-accent rounded-lg border px-3 py-2 text-sm outline-none"
          />
          <span class="mt-1 block text-xs text-zinc-500"
            >Nur Videos ab diesem Datum importieren.</span
          >
        </label>
        <div>
          <span class="mb-1 block text-sm font-medium">Limit pro Lauf</span>
          <div class="flex items-center gap-3">
            <label class="flex items-center gap-2 text-sm">
              <input type="checkbox" bind:checked={unlimited} class="accent-accent h-4 w-4" />
              unbegrenzt
            </label>
            {#if !unlimited}
              <input
                type="number"
                min="1"
                bind:value={maxVideos}
                class="border-line bg-surface focus:border-accent w-24 rounded-lg border px-2 py-1 text-sm outline-none"
              />
            {/if}
          </div>
        </div>
      </div>

      {#if existing}
        <p class="text-xs text-zinc-500">
          Zuletzt synchronisiert:
          {existing.lastSyncedAt
            ? new Date(existing.lastSyncedAt).toLocaleString('de-DE')
            : 'noch nie'}
          {#if existing.lastVideosQueued > 0}· {existing.lastVideosQueued} neue Videos{/if}
          {#if existing.lastError}<span class="text-red-400">
              · Fehler: {existing.lastError}</span
            >{/if}
        </p>
      {/if}

      <div class="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={saving || url.trim() === ''}
          class="bg-accent rounded-lg px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
        >
          {saving ? 'Speichert …' : existing ? 'Speichern' : 'Sync einrichten'}
        </button>
        {#if existing}
          <button
            type="button"
            onclick={() => void runNow()}
            disabled={running}
            class="border-line bg-surface hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm font-medium disabled:opacity-50"
          >
            {running ? 'Startet …' : 'Jetzt synchronisieren'}
          </button>
          <button
            type="button"
            onclick={() => void remove()}
            class="ml-auto text-sm text-red-400 hover:underline"
          >
            Entfernen
          </button>
        {/if}
      </div>
    </form>
  {/if}
</section>
