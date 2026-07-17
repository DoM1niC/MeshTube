<script lang="ts">
  // Onboarding der Capacitor-App: Instanz wählen (wie bei Fediverse-Apps).
  // Wird im Root-Layout statt der normalen Shell gerendert, solange keine
  // Instanz-URL gespeichert ist.
  import { setInstanceUrl } from '$lib/api';

  // Vorgeschlagene Standard-Instanz — vorbefüllt, aber jederzeit überschreibbar.
  const DEFAULT_INSTANCE = 'https://meshtube.eu';

  let input = $state(DEFAULT_INSTANCE);
  let busy = $state(false);
  let error = $state<string | null>(null);

  /** trim, Schema ergänzen (https:// als Default, http:// explizit erlaubt), trailing slash weg */
  function normalizeInput(raw: string): string | null {
    let url = raw.trim().replace(/\/+$/, '');
    if (url === '') return null;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
    try {
      // Validierung + Normalisierung (wirft bei kaputten Eingaben)
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
      return `${parsed.origin}${parsed.pathname === '/' ? '' : parsed.pathname}`.replace(
        /\/+$/,
        '',
      );
    } catch {
      return null;
    }
  }

  async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function connect(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    error = null;

    const url = normalizeInput(input);
    if (!url) {
      error = 'Bitte eine gültige URL eingeben, z. B. https://tube.example.org';
      return;
    }

    busy = true;
    try {
      const health = await fetchWithTimeout(`${url}/api/v1/healthz`, 8000);
      if (!health.ok) throw new Error('healthz');
      const config = await fetchWithTimeout(`${url}/api/v1/instance/config`, 8000);
      if (!config.ok) throw new Error('config');
      // Sicherstellen, dass die Antwort wie eine MeshTube-Konfiguration aussieht
      const body = (await config.json().catch(() => null)) as { auth?: unknown } | null;
      if (!body || typeof body !== 'object' || !('auth' in body)) throw new Error('shape');

      setInstanceUrl(url);
      location.reload();
    } catch {
      error =
        'Diese Instanz ist nicht erreichbar oder keine MeshTube-Instanz. Bitte URL prüfen und erneut versuchen.';
    } finally {
      busy = false;
    }
  }
</script>

<div class="bg-surface flex min-h-dvh items-center justify-center p-6">
  <div class="w-full max-w-md">
    <div class="mb-8 flex flex-col items-center gap-3 text-center">
      <span class="bg-accent flex h-14 w-14 items-center justify-center rounded-2xl shadow-lg">
        <svg class="h-8 w-8 text-white" viewBox="0 0 24 24" fill="currentColor">
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
      </span>
      <h1 class="text-2xl font-bold tracking-tight">MeshTube</h1>
      <p class="text-sm text-zinc-400">Dezentrale Videos — du wählst deine Heimat-Instanz.</p>
    </div>

    <form onsubmit={connect} class="border-line bg-surface-2 rounded-2xl border p-6">
      <h2 class="mb-4 font-semibold">Mit einer MeshTube-Instanz verbinden</h2>
      <label class="block">
        <span class="mb-1 block text-sm text-zinc-400">Instanz-URL</span>
        <input
          type="text"
          bind:value={input}
          required
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          inputmode="url"
          placeholder="https://tube.example.org"
          class="border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2.5 text-sm outline-none"
        />
      </label>

      {#if error}
        <p class="mt-3 rounded-lg bg-red-500/15 px-4 py-3 text-sm text-red-400">{error}</p>
      {/if}

      <button
        type="submit"
        disabled={busy}
        class="bg-accent hover:bg-accent-hover mt-4 w-full rounded-lg py-2.5 text-sm font-semibold text-white transition active:scale-[0.98] disabled:opacity-50 motion-reduce:transition-none"
      >
        {busy ? 'Prüfe Instanz …' : 'Verbinden'}
      </button>

      <p class="mt-4 text-xs text-zinc-500">
        Die Instanz-URL bekommst du von der Betreiberin oder dem Betreiber deiner MeshTube-Instanz.
        Du kannst sie später in den Einstellungen wechseln.
      </p>
    </form>
  </div>
</div>
