<script lang="ts">
  import { apiFetch } from '$lib/api';
  import type { StudioLiveStream } from '@meshtube/shared';
  import ChatModerators from '$lib/components/ChatModerators.svelte';
  import TagInput from '$lib/components/TagInput.svelte';
  import { confirmDialog, toast } from '$lib/ui.svelte';
  import { formatViews } from '$lib/format';

  let { data } = $props();

  const livestreamingEnabled = $derived(data.config?.livestreaming ?? false);

  // Writable $derived: folgt data.stream, wird aber vom Polling/Speichern überschrieben.
  let stream = $derived<StudioLiveStream>(data.stream);

  // Frisch erzeugter Klartext-Key (nur einmal sichtbar)
  let freshKey = $state<string | null>(null);

  let title = $state(data.stream.title);
  let description = $state(data.stream.description);
  let category = $state(data.stream.category);
  let tags = $state<string[]>([...data.stream.tags]);
  let recordVod = $state(data.stream.recordVod);
  let savingMeta = $state(false);

  // ── Live-Statistik (Polling der MediaMTX-Control-API) ────────────────
  interface StatsResp {
    status: 'offline' | 'live';
    ready: boolean;
    tracks: string[];
    bytesReceived: number;
    viewers: number;
    width: number | null;
    height: number | null;
    fps: number | null;
    sampledAt: number;
    startedAt: number | null;
  }
  let stats = $state<StatsResp | null>(null);
  let ingestKbps = $state<number | null>(null);
  let prevSample = $state<{ bytes: number; at: number } | null>(null);

  $effect(() => {
    const timer = setInterval(pollStats, 3000);
    void pollStats();
    return () => clearInterval(timer);
  });

  async function pollStats() {
    try {
      const res = await apiFetch(`/api/v1/live/studio/${data.channelId}/stats`);
      if (!res.ok) return;
      const next = (await res.json()) as StatsResp;
      if (prevSample && next.sampledAt > prevSample.at) {
        const deltaBytes = next.bytesReceived - prevSample.bytes;
        const deltaSec = (next.sampledAt - prevSample.at) / 1000;
        ingestKbps = deltaSec > 0 && deltaBytes >= 0 ? (deltaBytes * 8) / deltaSec / 1000 : 0;
      }
      prevSample = { bytes: next.bytesReceived, at: next.sampledAt };
      stats = next;
      // Live/Offline-Wechsel: Studio-Objekt (Zuschauer/Status) mitziehen
      if (next.status !== stream.status) {
        stream = { ...stream, status: next.status, viewers: next.viewers };
      } else {
        stream = { ...stream, viewers: next.viewers };
      }
    } catch {
      /* MediaMTX/Instanz kurz nicht erreichbar */
    }
  }

  // ── Stream-Key ───────────────────────────────────────────────────────
  async function generateKey() {
    if (stream.hasKey) {
      const ok = await confirmDialog({
        title: 'Stream-Key neu erzeugen?',
        message:
          'Der bisherige Key wird ungültig — laufende Streams brechen ab und OBS muss neu konfiguriert werden.',
        confirmLabel: 'Neu erzeugen',
        danger: true,
      });
      if (!ok) return;
    }
    const res = await apiFetch(`/api/v1/live/studio/${data.channelId}/key`, { method: 'POST' });
    if (!res.ok) {
      toast('Key konnte nicht erzeugt werden.', 'error');
      return;
    }
    const body = (await res.json()) as { key: string };
    freshKey = body.key;
    stream = { ...stream, hasKey: true };
    toast('Stream-Key erzeugt — jetzt kopieren, er wird nur einmal angezeigt.', 'success');
  }

  // ── Metadaten speichern ──────────────────────────────────────────────
  async function saveMeta(event: SubmitEvent) {
    event.preventDefault();
    savingMeta = true;
    const res = await apiFetch(`/api/v1/live/studio/${data.channelId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, description, category, tags, recordVod }),
    });
    savingMeta = false;
    if (res.ok) {
      stream = (await res.json()) as StudioLiveStream;
      toast('Gespeichert.', 'success');
    } else {
      toast('Speichern fehlgeschlagen.', 'error');
    }
  }

  // ── Browser-Publishing (WHIP) ────────────────────────────────────────
  let publishing = $state(false);
  let pc: RTCPeerConnection | null = null;
  let localStream: MediaStream | null = null;
  let previewEl = $state<HTMLVideoElement>();
  let localStats = $state<{ kbps: number; fps: number; resolution: string; codec: string } | null>(
    null,
  );
  let localStatsTimer: ReturnType<typeof setInterval> | null = null;
  let prevOutbound: { bytes: number; at: number } | null = null;

  async function goLiveBrowser(kind: 'camera' | 'screen') {
    try {
      localStream =
        kind === 'camera'
          ? await navigator.mediaDevices.getUserMedia({ video: true, audio: true })
          : await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    } catch {
      toast('Kein Zugriff auf Kamera/Bildschirm.', 'error');
      return;
    }
    if (previewEl) {
      previewEl.srcObject = localStream;
      void previewEl.play().catch(() => {});
    }
    const ticketRes = await apiFetch(`/api/v1/live/studio/${data.channelId}/publish-ticket`, {
      method: 'POST',
    });
    if (!ticketRes.ok) {
      toast('Publishing nicht erlaubt.', 'error');
      stopBrowser();
      return;
    }
    const ticket = (await ticketRes.json()) as { token: string; whipUrl: string };
    if (!ticket.whipUrl) {
      toast('Keine WHIP-URL konfiguriert (Admin).', 'error');
      stopBrowser();
      return;
    }
    try {
      const { whipPublish } = await import('$lib/webrtc');
      pc = await whipPublish(ticket.whipUrl, localStream, ticket.token);
      publishing = true;
      localStatsTimer = setInterval(pollLocalStats, 2000);
    } catch {
      toast('Verbindung zum Streaming-Server fehlgeschlagen.', 'error');
      stopBrowser();
    }
  }

  async function pollLocalStats() {
    if (!pc) return;
    const reports = await pc.getStats();
    let bytes = 0;
    let at = Date.now();
    let fps = 0;
    let width = 0;
    let height = 0;
    let codecId = '';
    const codecs: Record<string, string> = {};
    // RTCStats-Basistyp kennt die protokollspezifischen Felder nicht → any
    reports.forEach((report) => {
      const r = report as unknown as Record<string, unknown>;
      if (r.type === 'codec') {
        codecs[r.id as string] = String(r.mimeType ?? '').replace('video/', '');
      }
      if (r.type === 'outbound-rtp' && r.kind === 'video') {
        bytes = (r.bytesSent as number) ?? 0;
        at = (r.timestamp as number) ?? Date.now();
        fps = (r.framesPerSecond as number) ?? 0;
        width = (r.frameWidth as number) ?? 0;
        height = (r.frameHeight as number) ?? 0;
        codecId = (r.codecId as string) ?? '';
      }
    });
    let kbps = 0;
    if (prevOutbound && at > prevOutbound.at) {
      kbps = ((bytes - prevOutbound.bytes) * 8) / ((at - prevOutbound.at) / 1000) / 1000;
    }
    prevOutbound = { bytes, at };
    localStats = {
      kbps: Math.max(0, Math.round(kbps)),
      fps: Math.round(fps),
      resolution: width && height ? `${width}×${height}` : '—',
      codec: codecs[codecId] ?? '—',
    };
  }

  function stopBrowser() {
    if (localStatsTimer) clearInterval(localStatsTimer);
    localStatsTimer = null;
    prevOutbound = null;
    localStats = null;
    pc?.close();
    pc = null;
    localStream?.getTracks().forEach((t) => t.stop());
    localStream = null;
    if (previewEl) previewEl.srcObject = null;
    publishing = false;
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Kopiert.', 'success');
    } catch {
      toast('Kopieren fehlgeschlagen.', 'error');
    }
  }

  const obsKey = $derived(`${stream.ingest.streamPath}?pass=${freshKey ?? '<DEIN-STREAM-KEY>'}`);
  const inputClass =
    'border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none';
</script>

<svelte:head>
  <title>Live gehen — MeshTube</title>
</svelte:head>

<div class="mx-auto max-w-3xl space-y-6">
  <div class="flex items-center justify-between">
    <h1 class="flex items-center gap-2 text-2xl font-bold">
      <span
        class="flex items-center gap-1.5 rounded-md bg-red-600 px-2 py-1 text-xs font-bold text-white uppercase"
      >
        <span class="h-1.5 w-1.5 rounded-full bg-white"></span>
        {stream.status === 'live' ? 'Live' : 'Offline'}
      </span>
      Live gehen
    </h1>
    <a
      href="/live/@{stream.ingest.streamPath}"
      class="border-line hover:bg-surface-3 rounded-full border px-4 py-1.5 text-sm font-medium"
    >
      Zur Live-Seite
    </a>
  </div>

  {#if !livestreamingEnabled}
    <div class="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-300">
      Livestreaming ist auf dieser Instanz deaktiviert. Ein Admin muss es in den Einstellungen
      aktivieren.
    </div>
  {:else if !stream.canStream}
    <div class="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-300">
      Dein Konto ist nicht zum Streamen freigeschaltet. Bitte einen Admin darum.
    </div>
  {/if}

  <!-- Live-Statistik -->
  {#if stream.status === 'live'}
    <section class="border-line bg-surface-2/50 rounded-2xl border p-5">
      <h2 class="mb-3 flex items-center gap-2 font-semibold">Live-Statistik</h2>
      <dl class="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
        <div>
          <dt class="text-zinc-400">Zuschauer</dt>
          <dd class="font-medium tabular-nums">{formatViews(stream.viewers)}</dd>
        </div>
        <div>
          <dt class="text-zinc-400">Ingest-Bitrate</dt>
          <dd class="font-medium tabular-nums">
            {ingestKbps === null ? '—' : `${(ingestKbps / 1000).toFixed(1)} Mbit/s`}
          </dd>
        </div>
        <div>
          <dt class="text-zinc-400">Codecs</dt>
          <dd class="font-medium">{stats?.tracks?.join(', ') || '—'}</dd>
        </div>
        <div>
          <dt class="text-zinc-400">Auflösung</dt>
          <dd class="font-medium tabular-nums">
            {localStats?.resolution ??
              (stats?.width && stats?.height ? `${stats.width}×${stats.height}` : '—')}
          </dd>
        </div>
        <div>
          <dt class="text-zinc-400">FPS</dt>
          <dd class="font-medium tabular-nums">
            {localStats ? localStats.fps : (stats?.fps ?? '—')}
          </dd>
        </div>
        {#if localStats}
          <div>
            <dt class="text-zinc-400">Encoder</dt>
            <dd class="font-medium">{localStats.codec} · {localStats.kbps} kbit/s</dd>
          </div>
        {/if}
      </dl>
    </section>
  {/if}

  <!-- Browser-Publishing -->
  <section class="border-line bg-surface-2/50 rounded-2xl border p-5">
    <h2 class="mb-1 font-semibold">Im Browser streamen</h2>
    <p class="mb-3 text-sm text-zinc-400">
      Direkt aus Kamera oder Bildschirm senden — ohne OBS (WebRTC/WHIP).
    </p>
    <div
      class="theme-dark bg-surface mb-3 aspect-video overflow-hidden rounded-xl {publishing
        ? ''
        : 'hidden'}"
    >
      <video bind:this={previewEl} muted playsinline class="h-full w-full object-contain"></video>
    </div>
    {#if publishing}
      <button
        onclick={stopBrowser}
        class="rounded-full bg-red-600 px-5 py-2 text-sm font-semibold text-white hover:bg-red-500"
      >
        Stream beenden
      </button>
    {:else}
      <div class="flex flex-wrap gap-2">
        <button
          onclick={() => goLiveBrowser('camera')}
          disabled={!livestreamingEnabled || !stream.canStream}
          class="bg-accent hover:bg-accent-hover rounded-full px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          Kamera starten
        </button>
        <button
          onclick={() => goLiveBrowser('screen')}
          disabled={!livestreamingEnabled || !stream.canStream}
          class="border-line hover:bg-surface-3 rounded-full border px-5 py-2 text-sm font-semibold disabled:opacity-50"
        >
          Bildschirm teilen
        </button>
      </div>
    {/if}
  </section>

  <!-- OBS / externer Ingest -->
  <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
    <h2 class="font-semibold">OBS &amp; externe Encoder</h2>

    <div>
      <div class="mb-1 flex items-center justify-between">
        <span class="text-sm text-zinc-400">Stream-Key</span>
        <button onclick={generateKey} class="text-accent text-sm hover:underline">
          {stream.hasKey ? 'Neu erzeugen' : 'Erzeugen'}
        </button>
      </div>
      {#if freshKey}
        <div class="flex gap-2">
          <input readonly value={freshKey} class={inputClass} />
          <button
            onclick={() => copy(freshKey!)}
            class="border-line hover:bg-surface-3 shrink-0 rounded-lg border px-3 text-sm"
          >
            Kopieren
          </button>
        </div>
        <p class="mt-1 text-xs text-amber-400">
          Wird nur dieses eine Mal angezeigt — jetzt sicher speichern.
        </p>
      {:else if stream.hasKey}
        <p class="text-sm text-zinc-500">
          Ein Key ist gesetzt (verborgen). „Neu erzeugen" ersetzt ihn.
        </p>
      {:else}
        <p class="text-sm text-zinc-500">Noch kein Key erzeugt.</p>
      {/if}
    </div>

    <div class="space-y-2 text-sm">
      <div>
        <span class="text-zinc-400">RTMP-Server (OBS)</span>
        <div class="flex gap-2">
          <input readonly value={stream.ingest.rtmpUrl} class={inputClass} />
          <button
            onclick={() => copy(stream.ingest.rtmpUrl)}
            class="border-line hover:bg-surface-3 shrink-0 rounded-lg border px-3"
          >
            Kopieren
          </button>
        </div>
      </div>
      <div>
        <span class="text-zinc-400">OBS „Stream Key"</span>
        <div class="flex gap-2">
          <input readonly value={obsKey} class="{inputClass} font-mono" />
          <button
            onclick={() => copy(obsKey)}
            class="border-line hover:bg-surface-3 shrink-0 rounded-lg border px-3"
          >
            Kopieren
          </button>
        </div>
      </div>
      {#if stream.ingest.whipUrl}
        <div>
          <span class="text-zinc-400">WHIP (WebRTC, externer Encoder)</span>
          <input readonly value={stream.ingest.whipUrl} class="{inputClass} font-mono" />
          <p class="mt-1 text-xs text-zinc-500">
            Kein Key in der URL — im WHIP-Client als <span class="text-zinc-300">Bearer-Token</span>
            (bzw. Basic-Auth-Passwort) den Stream-Key <span class="font-mono">mts_…</span> angeben.
            Beispiel OBS: Dienst „WHIP", Server = obige URL, Feld „Bearer-Token" = Stream-Key.
            Fürs Streamen direkt aus diesem Browser einfach „Kamera starten" oben nutzen — dann
            ist kein Key nötig.
          </p>
        </div>
      {/if}
      {#if stream.ingest.moqUrl}
        <div>
          <span class="text-zinc-400">MoQ (Media over QUIC, nur Browser)</span>
          <input readonly value={stream.ingest.moqUrl} class="{inputClass} font-mono" />
        </div>
      {/if}
    </div>
  </section>

  <!-- Metadaten -->
  <form onsubmit={saveMeta} class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
    <h2 class="font-semibold">Stream-Details</h2>
    <label class="block">
      <span class="mb-1 block text-sm text-zinc-400">Titel</span>
      <input type="text" bind:value={title} maxlength="120" class={inputClass} />
    </label>
    <label class="block">
      <span class="mb-1 block text-sm text-zinc-400">Beschreibung</span>
      <textarea bind:value={description} rows="3" maxlength="5000" class={inputClass}></textarea>
    </label>
    <label class="block">
      <span class="mb-1 block text-sm text-zinc-400">Kategorie</span>
      <input
        type="text"
        bind:value={category}
        maxlength="50"
        placeholder="z. B. Gaming, Musik, Just Chatting"
        class={inputClass}
      />
    </label>
    <div>
      <span class="mb-1 block text-sm text-zinc-400">Tags</span>
      <TagInput bind:tags />
    </div>
    <label class="flex items-center gap-2 text-sm">
      <input type="checkbox" bind:checked={recordVod} class="accent-accent h-4 w-4" />
      Stream aufzeichnen und nach dem Ende als Video (VOD) speichern
    </label>
    <p class="text-xs text-zinc-500">
      Die Aufnahme erscheint nach dem Streamende als „nicht gelistetes" Video in deinem Studio (du
      wirst benachrichtigt) — dort kannst du sie veröffentlichen. Setzt eine vom Admin konfigurierte
      MediaMTX-Aufnahme voraus.
    </p>
    <button
      type="submit"
      disabled={savingMeta}
      class="bg-accent hover:bg-accent-hover rounded-lg px-6 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
    >
      {savingMeta ? 'Speichert …' : 'Speichern'}
    </button>
  </form>

  <ChatModerators channelId={data.channelId} streamId={stream.id} />
</div>
