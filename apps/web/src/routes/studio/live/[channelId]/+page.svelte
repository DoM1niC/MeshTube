<script lang="ts">
  import { untrack } from 'svelte';
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import type { LiveAccess, LiveIngestHealth, StudioLiveStream } from '@meshtube/shared';
  import ChatModerators from '#lib/components/ChatModerators.svelte';
  import LiveChat from '#lib/components/LiveChat.svelte';
  import TagInput from '#lib/components/TagInput.svelte';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';
  import { formatViews } from '#lib/format.ts';
  import { pollWhileVisible } from '#lib/poll.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import LiveAudienceSection from '#lib/components/LiveAudienceSection.svelte';
  import LiveCollaborators from '#lib/components/LiveCollaborators.svelte';
  import LiveHealthChart from '#lib/components/LiveHealthChart.svelte';
  import Select from '#lib/components/Select.svelte';
  import LiveDestinations from '#lib/components/LiveDestinations.svelte';
  import type { WhipSession } from '#lib/webrtc.ts';

  let { data } = $props();

  const livestreamingEnabled = $derived(data.config?.livestreaming ?? false);

  // Writable $derived: folgt data.stream, wird aber vom Polling/Speichern überschrieben.
  let stream = $derived<StudioLiveStream>(data.stream);
  // Für die Kind-Komponenten als eigener Wert: Props sind Getter, ein
  // durchgereichtes `stream.id` hinge an jeder Neuzuweisung von `stream`
  const streamId = $derived(stream.id);

  // Frisch erzeugter Klartext-Key (nur einmal sichtbar)
  let freshKey = $state<string | null>(null);

  // Chat in eigenes Fenster ausgelagert → Platzhalter mit Rückweg zeigen
  let chatPoppedOut = $state(false);

  // Formularwerte: Stand beim Öffnen — das Dashboard lädt seine Daten laufend
  // neu, das darf keine Eingabe überschreiben; ein anderer Kanal ist ein
  // anderer Pfad, den baut das Root-Layout neu auf
  const initial = untrack(() => data.stream);
  let title = $state(initial.title);
  let description = $state(initial.description);
  let category = $state(initial.category);
  let tags = $state<string[]>([...initial.tags]);
  let recordVod = $state(initial.recordVod);
  let clearChatOnEnd = $state(initial.clearChatOnEnd);
  let hlsFallback = $state(initial.hlsFallback);
  let savingMeta = $state(false);

  // ── Zugriffsschutz ───────────────────────────────────────────────────
  // Gilt ZUSÄTZLICH zur Kanal-Sichtbarkeit und kann sie nur verschärfen.
  let accessMode = $state<LiveAccess>(initial.access);
  let newPassword = $state('');
  let removePassword = $state(false);
  const accessOptions: { value: LiveAccess; labelKey: MessageKey }[] = [
    { value: 'inherit', labelKey: 'live.accessInherit' },
    { value: 'registered', labelKey: 'live.accessRegistered' },
    { value: 'circle', labelKey: 'live.accessCircle' },
    { value: 'password', labelKey: 'live.accessPassword' },
  ];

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
    /** Publisher weg, Gnadenfrist läuft */
    reconnecting?: boolean;
  }
  let stats = $state<StatsResp | null>(null);
  let ingestKbps = $state<number | null>(null);
  let prevSample = $state<{ bytes: number; at: number } | null>(null);

  // Nur solange der Tab sichtbar ist — beim Zurückkehren sofort frisch
  $effect(() => {
    void pollStats();
    return pollWhileVisible(pollStats, 3000);
  });

  // ── Übertragungsqualität ─────────────────────────────────────────────
  // Eigener Poll (5 s), weil jeder Aufruf serverseitig einen Messpunkt zieht:
  // Ein offenes Dashboard bekommt damit eine feinere Auflösung als der
  // 15-s-Reconciler, ohne dass ungenutzte Streams ständig abgefragt werden.
  // Im versteckten Tab pausiert er — der Reconciler misst weiter, der Verlauf
  // hat dann nur die gröbere Auflösung.
  let health = $state<LiveIngestHealth | null>(null);

  $effect(() => {
    if (!livestreamingEnabled) return;
    void pollHealth();
    return pollWhileVisible(pollHealth, 5000);
  });

  async function pollHealth() {
    try {
      const res = await apiFetch(`/api/v1/live/studio/${data.channelId}/health`);
      if (!res.ok) return;
      health = (await res.json()) as LiveIngestHealth;
    } catch {
      /* Instanz kurz nicht erreichbar */
    }
  }

  // Warnung → Text. Die Schwellen kennt der Server, hier steht nur, was sie
  // für den Streamer bedeuten.
  const WARNING_TEXTS: Record<string, MessageKey> = {
    'packet-loss': 'live.warnPacketLoss',
    'packet-loss-critical': 'live.warnPacketLossCritical',
    jitter: 'live.warnJitter',
    'no-video': 'live.warnNoVideo',
    'bitstream-unreadable': 'live.warnBitstreamUnreadable',
  };

  const PROTOCOL_LABELS: Record<string, string> = {
    webrtc: 'WHIP (WebRTC)',
    rtmp: 'RTMP',
    srt: 'SRT',
    rtsp: 'RTSP',
    moq: 'MoQ',
  };

  async function pollStats() {
    try {
      const res = await apiFetch(`/api/v1/live/studio/${data.channelId}/stats`);
      if (!res.ok) return;
      const next = (await res.json()) as StatsResp;
      // Überholte Antwort (Requests können sich überholen) → komplett ignorieren,
      // sonst vergiftet sie prevSample und die nächste Delta-Rechnung.
      if (prevSample && next.sampledAt <= prevSample.at) return;
      if (prevSample) {
        const deltaBytes = next.bytesReceived - prevSample.bytes;
        const deltaSec = (next.sampledAt - prevSample.at) / 1000;
        // Negatives Delta = MediaMTX-Pfad neu gestartet → Messung neu aufsetzen
        // statt eine 0 anzuzeigen.
        if (deltaSec > 0 && deltaBytes >= 0) ingestKbps = (deltaBytes * 8) / deltaSec / 1000;
      }
      prevSample = { bytes: next.bytesReceived, at: next.sampledAt };
      stats = next;
      // Status/Zuschauer ins Studio-Objekt — nur bei echter Änderung: Jede
      // Neuzuweisung rechnet alles neu, was an `stream` hängt
      const reconnecting = next.reconnecting ?? false;
      if (
        next.status !== stream.status ||
        next.viewers !== stream.viewers ||
        reconnecting !== stream.reconnecting
      ) {
        stream = { ...stream, status: next.status, viewers: next.viewers, reconnecting };
      }
    } catch {
      /* MediaMTX/Instanz kurz nicht erreichbar */
    }
  }

  // ── Stream-Key ───────────────────────────────────────────────────────
  async function generateKey() {
    if (stream.hasKey) {
      const ok = await confirmDialog({
        title: t('live.dashKeyRegenTitle'),
        message: t('live.dashKeyRegenMessage'),
        confirmLabel: t('live.dashKeyRegenConfirm'),
        danger: true,
      });
      if (!ok) return;
    }
    const res = await apiFetch(`/api/v1/live/studio/${data.channelId}/key`, {
      method: 'POST',
    }).catch(() => null);
    if (!res?.ok) {
      toast(t('live.keyCreateFailed'), 'error');
      return;
    }
    const body = (await res.json()) as { key: string };
    freshKey = body.key;
    stream = { ...stream, hasKey: true };
    toast(t('live.keyCreated'), 'success');
  }

  // ── Metadaten speichern ──────────────────────────────────────────────
  async function saveMeta(event: SubmitEvent) {
    event.preventDefault();
    if (savingMeta) return;
    savingMeta = true;
    const res = await apiFetch(`/api/v1/live/studio/${data.channelId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        description,
        category,
        tags,
        recordVod,
        clearChatOnEnd,
        hlsFallback,
        access: accessMode,
        // `undefined` heißt „unverändert", `null` heißt „löschen" — deshalb
        // hier bewusst drei Zustände statt eines leeren Strings.
        ...(removePassword
          ? { password: null }
          : newPassword.trim()
            ? { password: newPassword }
            : {}),
      }),
    }).catch(() => null);
    savingMeta = false;
    // Netzfehler: melden statt den Knopf für immer gesperrt zu lassen
    if (!res) {
      toast(t('studio.saveFailed'), 'error');
      return;
    }
    if (res.ok) {
      stream = (await res.json()) as StudioLiveStream;
      accessMode = stream.access;
      newPassword = '';
      removePassword = false;
      toast(t('studio.saved'), 'success');
    } else {
      const body = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      toast(body?.error?.message ?? t('studio.saveFailed'), 'error');
    }
  }

  // ── Gäste-Chat ───────────────────────────────────────────────────────
  // Schaltet SOFORT (eigener PATCH), nicht über „Speichern": in einer
  // Spam-Welle zählt jede Sekunde, und ungespeicherte Formularfelder bleiben
  // dabei unberührt.
  let savingGuestChat = $state(false);
  async function toggleAnonymousChat() {
    if (savingGuestChat) return;
    savingGuestChat = true;
    const next = !stream.anonymousChat;
    try {
      const res = await apiFetch(`/api/v1/live/studio/${data.channelId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ anonymousChat: next }),
      });
      if (!res.ok) throw new Error(String(res.status));
      stream = (await res.json()) as StudioLiveStream;
      toast(next ? t('live.anonymousChatOn') : t('live.anonymousChatOff'), 'success');
    } catch {
      toast(t('studio.saveFailed'), 'error');
    } finally {
      savingGuestChat = false;
    }
  }
  // Wo Gäste den Stream gar nicht sehen dürfen, bleibt der Schalter wirkungslos
  // (gespeicherter Stand, nicht das noch offene Formular)
  const guestChatNote = $derived.by<MessageKey | null>(() => {
    if (
      stream.channelAudience !== 'public' ||
      stream.access === 'registered' ||
      stream.access === 'circle'
    ) {
      return 'live.anonymousChatNeedsOpen';
    }
    return stream.access === 'password' ? 'live.anonymousChatPassword' : null;
  });

  // ── Browser-Publishing (WHIP) ────────────────────────────────────────
  let publishing = $state(false);
  let pc: RTCPeerConnection | null = null;
  let whip: WhipSession | null = null;
  // Netzweg weg: ICE-Restart bzw. Neuaufbau läuft (der Stream bleibt live)
  let publishReconnecting = $state(false);
  let localStream: MediaStream | null = null;
  let previewEl = $state<HTMLVideoElement>();
  let localStats = $state<{
    kbps: number;
    fps: number;
    resolution: string | null;
    codec: string;
  } | null>(null);
  let stopLocalStats: (() => void) | null = null;
  let prevOutbound: { bytes: number; at: number } | null = null;

  // ── Laufzeit / „Online seit" + Kennzahl-Texte (nach Publishing-State) ──
  let nowTs = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (nowTs = Date.now()), 1000);
    return () => clearInterval(t);
  });

  const isLive = $derived(stream.status === 'live' || publishing);
  const handle = $derived(stream.ingest.streamPath);

  // Standbild des laufenden Streams als Vorschau bei externem Encoder (der
  // Server erneuert es ~alle 20 s; beim Browser-Publishing zeigt <video> live).
  let studioThumb = $state<string | null>(null);
  $effect(() => {
    if (!isLive || publishing) {
      studioThumb = null;
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const base = resolveUrl(`/media/live/${data.channelId}/thumb.webp`);
    const load = () => {
      if (document.visibilityState !== 'visible') {
        // Versteckter Tab: nichts laden, beim Zurückkehren sofort weiter
        document.addEventListener('visibilitychange', load, { once: true });
        return;
      }
      const src = `${base}?t=${Date.now()}`;
      const img = new Image();
      img.onload = () => {
        if (cancelled) return;
        if (img.naturalWidth > 0) studioThumb = src;
        timer = setTimeout(load, 20_000);
      };
      img.onerror = () => {
        if (cancelled) return;
        timer = setTimeout(load, 10_000);
      };
      img.src = src;
    };
    load();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', load);
    };
  });

  function formatUptime(startedAt: number | null): string {
    if (!isLive || startedAt === null) return '00:00:00';
    const s = Math.max(0, Math.floor((nowTs - startedAt) / 1000));
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
  }
  const uptime = $derived(formatUptime(stats?.startedAt ?? stream.startedAt));

  // Auflösung als p-Label (kürzere Seite, damit Hochformat stimmt). Encoder
  // liefern oft krumme Maße (OBS/AV1: 1082 statt 1080) — auf die nächste
  // Standardstufe schnappen, solange die Abweichung ≤ 5 % ist.
  const P_LADDER = [4320, 2160, 1440, 1080, 720, 480, 360, 240, 144];
  function resolutionLabel(width: number, height: number): string {
    const short = Math.min(width, height);
    const matched = P_LADDER.find((s) => Math.abs(short - s) <= s * 0.05);
    return `${matched ?? short}p`;
  }

  const resolutionText = $derived(
    !isLive
      ? '—'
      : (localStats?.resolution ??
          (stats?.width && stats?.height ? resolutionLabel(stats.width, stats.height) : '—')),
  );
  const bitrateText = $derived.by(() => {
    if (!isLive) return '—';
    const kbps = localStats?.kbps ?? ingestKbps;
    return kbps === null || kbps === undefined ? '—' : `${(kbps / 1000).toFixed(1)} Mbit/s`;
  });
  const codecsText = $derived(
    !isLive ? '—' : (localStats?.codec ?? (stats?.tracks?.length ? stats.tracks.join(', ') : '—')),
  );

  async function requestPublishTicket(
    showErrors: boolean,
  ): Promise<{ token: string; whipUrl: string } | null> {
    const ticketRes = await apiFetch(`/api/v1/live/studio/${data.channelId}/publish-ticket`, {
      method: 'POST',
    }).catch(() => null);
    if (!ticketRes?.ok) {
      if (showErrors) toast(t('live.publishNotAllowed'), 'error');
      return null;
    }
    const ticket = (await ticketRes.json()) as { token: string; whipUrl: string };
    if (!ticket.whipUrl) {
      if (showErrors) toast(t('live.noWhipUrl'), 'error');
      return null;
    }
    return ticket;
  }

  /**
   * WHIP-Sitzung aufbauen. Reißt später der Netzweg ab, heilt webrtc.ts das per
   * ICE-Restart — der Stream bleibt für MediaMTX durchgehend online. Erst wenn
   * das nicht trägt (Sitzung weg), kommt `republish`: neues Ticket, neue
   * Sitzung. Dazwischen hält die Gnadenfrist des Servers den Stream am Leben.
   */
  async function connectWhip(ticket: { token: string; whipUrl: string }): Promise<void> {
    if (!localStream) throw new Error('kein Medienstrom');
    const { whipPublish } = await import('#lib/webrtc.ts');
    whip = await whipPublish(ticket.whipUrl, localStream, ticket.token, {
      onRestarting: () => (publishReconnecting = true),
      onConnected: () => (publishReconnecting = false),
      onFailed: () => void republish(),
    });
    pc = whip.pc;
  }

  let republishing = false;
  async function republish() {
    if (!publishing || republishing) return;
    republishing = true;
    publishReconnecting = true;
    whip?.close();
    whip = null;
    pc = null;
    try {
      for (const delay of [0, 2000, 4000, 8000, 12_000]) {
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
        if (!publishing) return;
        const ticket = await requestPublishTicket(false).catch(() => null);
        if (!ticket) continue;
        try {
          await connectWhip(ticket);
          return;
        } catch {
          /* nächster Versuch */
        }
      }
      toast(t('live.serverConnectFailed'), 'error');
      stopBrowser();
    } finally {
      republishing = false;
    }
  }

  // Aufbau läuft: Ein zweiter Klick holte sonst einen zweiten Medienstrom — der
  // erste bliebe ohne Besitzer offen (Kamera-Licht an, nichts stoppt ihn mehr).
  let goingLive = false;
  // Seite verlassen: Kamera/Mikro und WHIP-Sitzung gehören dieser Seite. Ohne
  // das lief die Übertragung nach einem Seitenwechsel unsichtbar weiter, und
  // „Stream beenden" ließ sie über `republish` sogar wieder neu aufbauen.
  let destroyed = false;
  $effect(() => () => {
    destroyed = true;
    stopBrowser();
  });

  async function goLiveBrowser(kind: 'camera' | 'screen') {
    if (goingLive || publishing) return;
    goingLive = true;
    try {
      try {
        localStream =
          kind === 'camera'
            ? await navigator.mediaDevices.getUserMedia({ video: true, audio: true })
            : await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      } catch {
        toast(t('live.mediaAccessDenied'), 'error');
        return;
      }
      if (previewEl) {
        previewEl.srcObject = localStream;
        void previewEl.play().catch(() => {});
      }
      let ticket: { token: string; whipUrl: string } | null = null;
      try {
        ticket = await requestPublishTicket(true);
      } catch {
        toast(t('live.serverConnectFailed'), 'error');
      }
      if (!ticket || destroyed) {
        stopBrowser();
        return;
      }
      try {
        await connectWhip(ticket);
        if (destroyed) {
          stopBrowser();
          return;
        }
        publishing = true;
        stopLocalStats = pollWhileVisible(pollLocalStats, 2000);
      } catch (err) {
        // Abgelehnt (WebRtcHandshakeError) ist etwas anderes als nicht erreichbar:
        // mit dem Status lässt sich die Ursache finden (Ticket, Codec, Pfad)
        const status = (err as { status?: unknown } | null)?.status;
        toast(
          typeof status === 'number'
            ? t('live.serverRejected', { status })
            : t('live.serverConnectFailed'),
          'error',
        );
        stopBrowser();
      }
    } finally {
      goingLive = false;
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
      resolution: width && height ? resolutionLabel(width, height) : null,
      codec: codecs[codecId] ?? '—',
    };
  }

  function stopBrowser() {
    stopLocalStats?.();
    stopLocalStats = null;
    prevOutbound = null;
    localStats = null;
    publishReconnecting = false;
    whip?.close();
    whip = null;
    pc = null;
    localStream?.getTracks().forEach((t) => t.stop());
    localStream = null;
    if (previewEl) previewEl.srcObject = null;
    publishing = false;
  }

  /**
   * Stream SOFORT beenden. Ohne diesen Aufruf hielte die Gnadenfrist des
   * Servers den Stream nach dem Auflegen noch 30 s „live" (die Zuschauer sähen
   * „geht gleich weiter" statt „beendet").
   */
  let ending = $state(false);
  async function endStreamNow() {
    ending = true;
    try {
      const res = await apiFetch(`/api/v1/live/studio/${data.channelId}/end`, { method: 'POST' });
      if (res.ok) stream = (await res.json()) as StudioLiveStream;
    } catch {
      /* Server kurz weg — die Gnadenfrist beendet den Stream ohnehin */
    } finally {
      ending = false;
    }
  }

  function stopAndEnd() {
    stopBrowser();
    void endStreamNow();
  }

  async function endExternalStream() {
    const ok = await confirmDialog({
      title: t('live.dashEndConfirmTitle'),
      message: t('live.dashEndConfirmText'),
      confirmLabel: t('live.dashEndStream'),
      danger: true,
    });
    if (ok) await endStreamNow();
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(t('common.copied'), 'success');
    } catch {
      toast(t('common.copyFailed'), 'error');
    }
  }

  // ── Zugangsdaten: Protokoll-Tabs (nur was das Backend liefert) ───────
  type Proto = 'rtmp' | 'whip' | 'moq';
  const protoTabs = $derived(
    (
      [
        { id: 'rtmp', label: 'RTMP', url: stream.ingest.rtmpUrl },
        { id: 'whip', label: 'WHIP', url: stream.ingest.whipUrl },
        { id: 'moq', label: 'MoQ', url: stream.ingest.moqUrl },
      ] as { id: Proto; label: string; url: string }[]
    ).filter((tab) => !!tab.url),
  );
  let proto = $state<Proto>('rtmp');

  const access = $derived.by(() => {
    const key = freshKey ?? t('live.dashKeyPlaceholder');
    if (proto === 'whip') {
      return {
        desc: t('live.dashWhipDesc'),
        server: stream.ingest.whipUrl,
        credLabel: t('live.dashWhipCred'),
        cred: key,
        hint: t('live.dashWhipHint'),
      };
    }
    if (proto === 'moq') {
      // Nur die Publish-Adresse — das Zusehen läuft integriert im MeshTube-Player
      return {
        desc: t('live.dashMoqDesc'),
        server: stream.ingest.moqUrl,
        credLabel: null,
        cred: '',
        hint: t('live.dashMoqHint'),
      };
    }
    return {
      desc: t('live.dashRtmpDesc'),
      server: stream.ingest.rtmpUrl,
      credLabel: t('live.dashRtmpCred'),
      cred: `${stream.ingest.streamPath}?pass=${key}`,
      hint: null,
    };
  });

  const inputClass =
    'border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none';
  const cardClass = 'border-accent/30 bg-surface-2/40 rounded-2xl border';
  const pillBtn =
    'border-accent/50 text-accent-text hover:bg-accent/10 flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium';
</script>

<svelte:head>
  <title>{pageTitle(t('live.dashTitle'))}</title>
</svelte:head>

{#snippet ico(name: string)}
  <svg
    class="h-4 w-4 shrink-0"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    {#if name === 'gauge'}
      <path d="M12 14a2 2 0 100-4 2 2 0 000 4z" /><path d="M13.4 12.6 19 7" /><path
        d="M4 20a9 9 0 1116 0"
      />
    {:else if name === 'signal'}
      <circle cx="12" cy="20" r="1" fill="currentColor" stroke="none" /><path
        d="M4.9 16.1a6 6 0 0114.2 0"
      /><path d="M2 12.5a10 10 0 0120 0" />
    {:else if name === 'power'}
      <path d="M18.36 6.64a9 9 0 11-12.73 0" /><line x1="12" y1="2" x2="12" y2="12" />
    {:else if name === 'users'}
      <path d="M17 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2" /><circle cx="9.5" cy="7" r="4" /><path
        d="M22 21v-2a4 4 0 00-3-3.87"
      /><path d="M16 3.13a4 4 0 010 7.75" />
    {:else if name === 'clock'}
      <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
    {:else if name === 'monitor'}
      <rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" />
    {:else if name === 'activity'}
      <path d="M22 12h-4l-3 8L9 4l-3 8H2" />
    {:else if name === 'chip'}
      <rect x="6" y="6" width="12" height="12" rx="1.5" /><path
        d="M9 2v2M15 2v2M9 20v2M15 20v2M2 9h2M2 15h2M20 9h2M20 15h2"
      />
    {:else if name === 'key'}
      <circle cx="7.5" cy="15.5" r="3.5" /><path d="M10 13 20 3M17 6l2 2M14 9l1.5 1.5" />
    {:else if name === 'video'}
      <path d="M23 7l-7 5 7 5V7z" /><rect x="1" y="5" width="15" height="14" rx="2" />
    {:else if name === 'chart'}
      <path d="M3 3v18h18" /><path d="M7 14l3-3 3 3 5-6" />
    {:else if name === 'broadcast'}
      <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" /><path
        d="M8.5 8.5a5 5 0 000 7M15.5 8.5a5 5 0 010 7M5.6 5.6a9 9 0 000 12.8M18.4 5.6a9 9 0 010 12.8"
      />
    {:else if name === 'screen'}
      <rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" />
    {:else if name === 'copy'}
      <rect x="9" y="9" width="13" height="13" rx="2" /><path
        d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"
      />
    {:else if name === 'sliders'}
      <line x1="4" y1="21" x2="4" y2="14" /><line x1="4" y1="10" x2="4" y2="3" /><line
        x1="12"
        y1="21"
        x2="12"
        y2="12"
      /><line x1="12" y1="8" x2="12" y2="3" /><line x1="20" y1="21" x2="20" y2="16" /><line
        x1="20"
        y1="12"
        x2="20"
        y2="3"
      /><line x1="1" y1="14" x2="7" y2="14" /><line x1="9" y1="8" x2="15" y2="8" /><line
        x1="17"
        y1="16"
        x2="23"
        y2="16"
      />
    {:else if name === 'video-off'}
      <path
        d="M16 16v1a2 2 0 01-2 2H3a2 2 0 01-2-2V7a2 2 0 012-2h2m5.66 0H14a2 2 0 012 2v3.34l1 1L23 7v10"
      /><line x1="1" y1="1" x2="23" y2="23" />
    {/if}
  </svg>
{/snippet}

{#snippet copyField(label: string, value: string, mono: boolean)}
  <div>
    <p class="mb-1 text-sm text-zinc-400">{label}</p>
    <div class="flex gap-2">
      <input readonly {value} class="{inputClass} {mono ? 'font-mono' : ''}" />
      <button
        type="button"
        onclick={() => copy(value)}
        class="border-line hover:bg-surface-3 text-accent-text flex shrink-0 items-center rounded-lg border px-3"
        aria-label={t('common.copy')}
        title={t('common.copy')}
      >
        {@render ico('copy')}
      </button>
    </div>
  </div>
{/snippet}

<div class="mx-auto max-w-6xl space-y-6">
  <!-- Kopfzeile -->
  <div class="flex flex-wrap items-center justify-between gap-3">
    <h1 class="flex items-center gap-2 text-2xl font-bold">
      <span class="text-accent-text">{@render ico('gauge')}</span>
      {t('live.dashTitle')}
      {#if isLive}
        <span
          class="flex items-center gap-1.5 rounded-md bg-red-600 px-2 py-1 text-xs font-bold text-white uppercase"
        >
          <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-white"></span> Live
        </span>
      {/if}
    </h1>
    <div class="flex flex-wrap gap-2">
      <a href="/channel/@{handle}" class={pillBtn}
        >{@render ico('video')} {t('live.dashMyChannel')}</a
      >
      <a href="/studio/analytics" class={pillBtn}>{@render ico('chart')} {t('live.dashStats')}</a>
      <a href="/live/@{handle}" class={pillBtn}
        >{@render ico('broadcast')} {t('live.dashToLivePage')}</a
      >
    </div>
  </div>

  {#if !livestreamingEnabled}
    <div class="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-300">
      {t('studio.livestreamingDisabled')}
    </div>
  {:else if !stream.canStream}
    <div class="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-300">
      {t('live.dashNotAllowed')}
    </div>
  {/if}
  {#if stream.reconnecting}
    <div
      class="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-300"
      role="status"
    >
      {t('live.dashReconnecting')}
    </div>
  {/if}

  <!-- Dashboard-Reihe: Stream-Status + „Jetzt live gehen" -->
  <div class="grid gap-6 lg:grid-cols-3">
    <!-- Stream-Status -->
    <section class="{cardClass} p-5 lg:col-span-2">
      <h2 class="mb-4 flex items-center gap-2 font-bold">
        <span class="text-accent-text">{@render ico('signal')}</span>
        {t('live.dashStatus')}
      </h2>
      <div class="grid gap-4 md:grid-cols-5">
        <!-- Vorschau -->
        <div
          class="theme-dark bg-surface relative aspect-video overflow-hidden rounded-xl md:col-span-2"
        >
          <video
            bind:this={previewEl}
            muted
            playsinline
            class="h-full w-full object-contain {publishing ? '' : 'hidden'}"
          ></video>
          {#if !publishing}
            <div
              class="absolute inset-0 flex flex-col items-center justify-center gap-2 text-zinc-600"
            >
              {#if isLive}
                {#if studioThumb}
                  <img
                    src={studioThumb}
                    alt=""
                    class="absolute inset-0 h-full w-full object-cover"
                  />
                  <span
                    class="absolute bottom-2 left-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] font-medium text-white"
                  >
                    {t('live.dashExternalEncoder')}
                  </span>
                {:else}
                  <span class="text-accent-text"
                    ><svg
                      class="h-10 w-10"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.5"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      ><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" /><path
                        d="M8.5 8.5a5 5 0 000 7M15.5 8.5a5 5 0 010 7M5.6 5.6a9 9 0 000 12.8M18.4 5.6a9 9 0 010 12.8"
                      /></svg
                    ></span
                  >
                  <span class="text-xs text-zinc-400">{t('live.dashExternalEncoder')}</span>
                {/if}
              {:else}
                <svg
                  class="h-12 w-12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  ><path
                    d="M16 16v1a2 2 0 01-2 2H3a2 2 0 01-2-2V7a2 2 0 012-2h2m5.66 0H14a2 2 0 012 2v3.34l1 1L23 7v10"
                  /><line x1="1" y1="1" x2="23" y2="23" /></svg
                >
              {/if}
            </div>
          {/if}
        </div>

        <!-- Kennzahl-Kacheln -->
        <div class="grid grid-cols-3 gap-2.5 md:col-span-3">
          <div
            class="border-line bg-surface flex flex-col items-center rounded-xl border p-3 text-center"
          >
            <p class="flex items-center gap-1.5 text-xs text-zinc-400">
              <span class="text-accent-text">{@render ico('power')}</span>
              {t('studio.statusLabel')}
            </p>
            <div class="mt-2">
              {#if isLive}
                <span
                  class="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-2 py-0.5 text-xs font-bold text-white uppercase"
                >
                  <span class="h-1.5 w-1.5 animate-pulse rounded-full bg-white"></span> Live
                </span>
              {:else}
                <span
                  class="inline-flex items-center rounded-md bg-red-600 px-2 py-0.5 text-xs font-bold text-white uppercase"
                >
                  Offline
                </span>
              {/if}
            </div>
          </div>
          <div
            class="border-line bg-surface flex flex-col items-center rounded-xl border p-3 text-center"
          >
            <p class="flex items-center gap-1.5 text-xs text-zinc-400">
              <span class="text-accent-text">{@render ico('users')}</span>
              {t('live.dashViewers')}
            </p>
            <p class="mt-2 text-lg font-bold tabular-nums">{formatViews(stream.viewers)}</p>
          </div>
          <div
            class="border-line bg-surface flex flex-col items-center rounded-xl border p-3 text-center"
          >
            <p class="flex items-center gap-1.5 text-xs text-zinc-400">
              <span class="text-accent-text">{@render ico('clock')}</span>
              {t('live.dashOnlineSince')}
            </p>
            <p class="mt-2 text-lg font-bold tabular-nums">{uptime}</p>
          </div>
          <div
            class="border-line bg-surface flex flex-col items-center rounded-xl border p-3 text-center"
          >
            <p class="flex items-center gap-1.5 text-xs text-zinc-400">
              <span class="text-accent-text">{@render ico('monitor')}</span>
              {t('live.dashResolution')}
            </p>
            <p class="mt-2 text-lg font-bold tabular-nums">{resolutionText}</p>
          </div>
          <div
            class="border-line bg-surface flex flex-col items-center rounded-xl border p-3 text-center"
          >
            <p class="flex items-center gap-1.5 text-xs text-zinc-400">
              <span class="text-accent-text">{@render ico('activity')}</span> Bitrate
            </p>
            <p class="mt-2 text-lg font-bold tabular-nums">{bitrateText}</p>
          </div>
          <div
            class="border-line bg-surface flex flex-col items-center rounded-xl border p-3 text-center"
          >
            <p class="flex items-center gap-1.5 text-xs text-zinc-400">
              <span class="text-accent-text">{@render ico('chip')}</span> Codecs
            </p>
            <p class="mt-2 text-sm font-bold">{codecsText}</p>
          </div>
        </div>
      </div>
    </section>

    <!-- Jetzt live gehen -->
    <section class="{cardClass} flex flex-col p-5">
      <h2 class="mb-1 flex items-center gap-2 font-bold">
        <span class="text-accent-text">{@render ico('broadcast')}</span>
        {t('live.dashGoLive')}
      </h2>
      <p class="mb-4 text-sm text-zinc-400">
        {t('live.dashGoLiveHint')}
      </p>
      {#if publishing}
        <div class="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">
          {t('live.dashYouAreLive')} <span class="font-mono tabular-nums">{uptime}</span>.
        </div>
        {#if publishReconnecting}
          <p
            class="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-300"
            role="status"
          >
            {t('live.dashPublishReconnecting')}
          </p>
        {/if}
        <button
          onclick={stopAndEnd}
          class="mt-3 rounded-full bg-red-600 px-5 py-2 text-sm font-semibold text-white hover:bg-red-500"
        >
          {t('live.dashStopStream')}
        </button>
      {:else}
        {#if stream.status === 'live'}
          <!-- Läuft über einen externen Encoder (OBS …): hier lässt er sich
               trotzdem sofort beenden, ohne die Gnadenfrist abzuwarten -->
          <div
            class="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300"
          >
            {t('live.dashExternalLive')}
          </div>
          <button
            onclick={endExternalStream}
            disabled={ending}
            class="mb-4 rounded-full bg-red-600 px-5 py-2 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-50"
          >
            {t('live.dashEndStream')}
          </button>
        {/if}
        <div class="flex flex-col gap-2">
          <button
            onclick={() => goLiveBrowser('camera')}
            disabled={!livestreamingEnabled || !stream.canStream}
            class="bg-accent hover:bg-accent-hover flex items-center justify-center gap-2 rounded-lg px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
          >
            {@render ico('video')}
            {t('live.dashStartCamera')}
          </button>
          <button
            onclick={() => goLiveBrowser('screen')}
            disabled={!livestreamingEnabled || !stream.canStream}
            class="border-line hover:bg-surface-3 flex items-center justify-center gap-2 rounded-lg border px-5 py-2.5 text-sm font-semibold disabled:opacity-50"
          >
            {@render ico('screen')}
            {t('live.dashShareScreen')}
          </button>
        </div>
        <p class="mt-3 text-xs text-zinc-500">
          {t('live.dashPreferObs')}
        </p>
      {/if}
    </section>
  </div>

  <!-- Multistreaming: Weiterleitung an weitere Plattformen -->
  {#if livestreamingEnabled}
    <LiveDestinations
      channelId={data.channelId}
      live={stream.status === 'live'}
      ingestProtocol={stream.ingestProtocol}
    />
  {/if}

  <!-- Übertragungsqualität: was auf dem Weg zum Server ankommt -->
  <section class="{cardClass} mb-6 p-5">
    <h2 class="mb-1 flex items-center gap-2 font-bold">
      <span class="text-accent-text">{@render ico('chart')}</span>
      {t('live.healthTitle')}
    </h2>
    <p class="mb-4 text-sm text-zinc-400">{t('live.healthHint')}</p>

    {#if !health?.online}
      <p class="text-sm text-zinc-500">{t('live.healthOffline')}</p>
    {:else}
      <!-- Befunde zuerst: Wer hier landet, sucht nach einem Problem. -->
      {#each health.warnings as warning (warning)}
        <div
          class="mb-3 rounded-lg border p-3 text-sm {warning === 'packet-loss-critical' ||
          warning === 'no-video'
            ? 'border-red-500/30 bg-red-500/10 text-red-300'
            : 'border-amber-500/30 bg-amber-500/10 text-amber-300'}"
        >
          {t(WARNING_TEXTS[warning])}
        </div>
      {/each}

      <LiveHealthChart samples={health.samples} />

      <dl class="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
        <div>
          <dt class="text-xs text-zinc-500">{t('live.healthProtocol')}</dt>
          <dd class="font-medium">
            {health.protocol ? PROTOCOL_LABELS[health.protocol] : t('live.healthUnknown')}
          </dd>
        </div>
        <div>
          <dt class="text-xs text-zinc-500">{t('live.healthBitrate')}</dt>
          <dd class="font-mono tabular-nums">{health.kbps} kbit/s</dd>
        </div>
        <div>
          <dt class="text-xs text-zinc-500">{t('live.healthLoss')}</dt>
          <dd
            class="font-mono tabular-nums {health.lossPercent >= 0.1
              ? 'text-red-400'
              : 'text-emerald-400'}"
          >
            {health.lossPercent.toFixed(2)} %
          </dd>
        </div>
        <div>
          <dt class="text-xs text-zinc-500">{t('live.healthResolution')}</dt>
          <dd class="font-mono tabular-nums">
            {health.width && health.height
              ? `${health.width}×${health.height}`
              : t('live.healthUnknown')}
          </dd>
        </div>
        <div>
          <dt class="text-xs text-zinc-500">{t('live.healthCodecs')}</dt>
          <dd class="font-medium">{health.codecs.join(', ') || '—'}</dd>
        </div>
        <div>
          <dt class="text-xs text-zinc-500">{t('live.healthJitter')}</dt>
          <dd class="font-mono tabular-nums">{health.jitterMs.toFixed(1)} ms</dd>
        </div>
        {#if health.encoder}
          <div class="col-span-2 sm:col-span-3">
            <dt class="text-xs text-zinc-500">{t('live.healthEncoder')}</dt>
            <dd class="truncate text-xs text-zinc-400" title={health.encoder}>{health.encoder}</dd>
          </div>
        {/if}
      </dl>
    {/if}
  </section>

  <!-- Zugangsdaten + Chat-Moderation | Stream-Details -->
  <div class="grid items-start gap-6 lg:grid-cols-2">
    <!-- Linke Spalte: die Stream-Details rechts sind deutlich höher — den
         Leerraum unter den Zugangsdaten füllt die Chat-Moderation. -->
    <div class="space-y-6">
      <!-- Zugangsdaten (Protokoll-Tabs) -->
      <section class="{cardClass} p-5">
        <h2 class="mb-4 flex items-center gap-2 font-bold">
          <span class="text-accent-text">{@render ico('key')}</span>
          {t('live.dashCredentials')}
        </h2>

        <div
          class="border-line bg-surface mb-4 grid gap-1 rounded-lg border p-1"
          style="grid-template-columns: repeat({protoTabs.length}, minmax(0, 1fr));"
        >
          {#each protoTabs as tab (tab.id)}
            <button
              type="button"
              onclick={() => (proto = tab.id)}
              class="rounded-md px-3 py-2 text-sm font-medium transition-colors {proto === tab.id
                ? 'bg-accent text-white'
                : 'text-zinc-300 hover:bg-surface-3'}"
            >
              {tab.label}
            </button>
          {/each}
        </div>

        <p class="mb-3 text-sm text-zinc-400">{access.desc}</p>

        <div class="space-y-3">
          {@render copyField('Server URL', access.server, true)}
          {#if access.credLabel}
            {@render copyField(access.credLabel, access.cred, true)}
          {/if}
          {#if access.hint}
            <p class="text-xs text-zinc-500">{access.hint}</p>
          {/if}
        </div>

        {#if freshKey}
          <p class="mt-3 text-xs text-amber-400">
            {t('live.dashKeyOnce')}
          </p>
        {:else if stream.hasKey}
          <p class="mt-3 text-xs text-zinc-500">
            {t('live.dashKeySet')}
          </p>
        {:else}
          <p class="mt-3 text-xs text-zinc-500">{t('live.dashNoKey')}</p>
        {/if}

        <button
          onclick={generateKey}
          class="bg-accent hover:bg-accent-hover mt-4 flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-semibold text-white"
        >
          <svg
            class="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            ><path d="M23 4v6h-6M1 20v-6h6" /><path
              d="M3.5 9a9 9 0 0114.9-3.4L23 10M1 14l4.6 4.4A9 9 0 0020.5 15"
            /></svg
          >
          {t('live.dashGenerateKey')}
        </button>
      </section>

      <!-- Live-Chat direkt im Dashboard: der Streamer liest, schreibt und
         moderiert hier, ohne die Live-Seite öffnen zu müssen. Das Panel hält
         seinen eigenen WebSocket und funktioniert auch vor dem Stream-Start. -->
      {#if chatPoppedOut}
        <!-- Chat läuft im eigenen Fenster: Platzhalter mit dem Weg zurück
           (gleiches Muster wie auf der Live-Seite). -->
        <div
          class="border-line bg-surface-2/40 flex h-[32rem] flex-col items-center justify-center gap-3 rounded-2xl border px-6 text-center"
        >
          <svg
            class="h-10 w-10 text-zinc-600"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
          >
            <path stroke-linecap="round" stroke-linejoin="round" d="M7 17 17 7M9 7h8v8" />
          </svg>
          <p class="text-sm text-zinc-400">{t('live.chatPopoutOpen')}</p>
          <button
            onclick={() => (chatPoppedOut = false)}
            class="border-line hover:bg-surface-3 rounded-full border px-4 py-1.5 text-sm font-medium"
          >
            {t('live.chatPopoutRestore')}
          </button>
        </div>
      {:else}
        <LiveChat
          {streamId}
          loggedIn={data.user !== null}
          channelHandle={handle}
          onPopout={() => (chatPoppedOut = true)}
          class="border-line bg-surface-2/40 h-[32rem] rounded-2xl border"
        />
      {/if}

      <section class="{cardClass} space-y-2 p-5">
        <div class="flex items-center justify-between gap-4">
          <span class="min-w-0">
            <span class="block text-sm font-semibold">{t('live.anonymousChat')}</span>
            <span class="block text-xs text-zinc-500">{t('live.anonymousChatHint')}</span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={stream.anonymousChat}
            aria-label={t('live.anonymousChat')}
            disabled={savingGuestChat}
            onclick={toggleAnonymousChat}
            class="inline-flex h-6 w-11 shrink-0 items-center rounded-full px-0.5 transition-colors disabled:opacity-60 {stream.anonymousChat
              ? 'bg-accent'
              : 'bg-zinc-600'}"
          >
            <span
              class="h-5 w-5 rounded-full bg-white transition-transform {stream.anonymousChat
                ? 'translate-x-5'
                : 'translate-x-0'}"
            ></span>
          </button>
        </div>
        {#if stream.anonymousChat && guestChatNote}
          <p class="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-400">
            {t(guestChatNote)}
          </p>
        {/if}
      </section>

      <ChatModerators channelId={data.channelId} {streamId} />
    </div>

    <!-- Stream-Details. Die Mit-Streamer haben ein eigenes Formular (Einladen)
         und stehen deshalb AUSSERHALB dieses <form>: Verschachtelte Formulare
         verwirft der HTML-Parser beim Server-Rendering, und die Hydration hing
         danach an falschen Knoten. Speichern gehört über form= trotzdem hierher. -->
    <section class="{cardClass} space-y-4 p-5">
      <form id="stream-details" onsubmit={saveMeta} class="space-y-4">
        <h2 class="flex items-center gap-2 font-bold">
          <span class="text-accent-text">{@render ico('sliders')}</span>
          {t('live.dashDetails')}
        </h2>
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">{t('common.title')}</span>
          <input type="text" bind:value={title} maxlength="120" class={inputClass} />
        </label>
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">{t('common.description')}</span>
          <textarea bind:value={description} rows="3" maxlength="5000" class={inputClass}
          ></textarea>
          <span class="mt-1 block text-xs text-zinc-500">
            {t('live.dashMarkdownHint')}
          </span>
        </label>
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">{t('common.category')}</span>
          <input
            type="text"
            bind:value={category}
            maxlength="50"
            placeholder={t('live.dashCategoryPlaceholder')}
            class={inputClass}
          />
        </label>
        <div>
          <span class="mb-1 block text-sm text-zinc-400">Tags</span>
          <TagInput bind:tags />
        </div>
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={recordVod} class="accent-accent h-4 w-4" />
          {t('live.dashRecord')}
        </label>
        <p class="text-xs text-zinc-500">
          {t('live.dashRecordHint')}
        </p>
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={clearChatOnEnd} class="accent-accent h-4 w-4" />
          {t('live.clearChatOnEnd')}
        </label>
        <p class="text-xs text-zinc-500">{t('live.clearChatOnEndHint')}</p>

        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={hlsFallback} class="accent-accent h-4 w-4" />
          {t('live.hlsFallbackToggle')}
        </label>
        <p class="text-xs text-zinc-500">{t('live.hlsFallbackHint')}</p>

        <!-- Zugriffsschutz: gilt ZUSÄTZLICH zur Kanal-Sichtbarkeit -->
        <div class="border-line space-y-3 border-t pt-4">
          <div>
            <h3 class="text-sm font-semibold">{t('live.protectionTitle')}</h3>
            <p class="mt-0.5 text-xs text-zinc-500">{t('live.accessHint')}</p>
          </div>
          <Select
            value={accessMode}
            options={accessOptions.map((o) => ({ value: o.value, label: t(o.labelKey) }))}
            onChange={(v) => (accessMode = v as LiveAccess)}
            ariaLabel={t('live.protectionTitle')}
          />

          {#if accessMode === 'password'}
            <div class="space-y-2">
              {#if stream.hasPassword && !removePassword}
                <div class="flex items-center gap-2 text-xs text-zinc-400">
                  <span
                    class="rounded-full bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-400"
                  >
                    {t('live.passwordSet')}
                  </span>
                  <button
                    type="button"
                    onclick={() => (removePassword = true)}
                    class="text-red-400 hover:underline"
                  >
                    {t('live.passwordRemove')}
                  </button>
                </div>
              {/if}
              <label class="block">
                <span class="mb-1 block text-sm text-zinc-400">{t('live.passwordNew')}</span>
                <input
                  type="text"
                  bind:value={newPassword}
                  maxlength="128"
                  autocomplete="off"
                  placeholder={stream.hasPassword ? '••••••••' : ''}
                  class={inputClass}
                  oninput={() => (removePassword = false)}
                />
              </label>
            </div>
          {/if}

          {#if accessMode === 'circle'}
            <LiveAudienceSection channelId={data.channelId} />
          {/if}
        </div>
      </form>

      <!-- Mit-Streamer -->
      <div class="border-line border-t pt-4">
        <LiveCollaborators channelId={data.channelId} />
      </div>
      <button
        type="submit"
        form="stream-details"
        disabled={savingMeta}
        class="bg-accent hover:bg-accent-hover rounded-lg px-6 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
      >
        {savingMeta ? t('studio.saving') : t('common.save')}
      </button>
    </section>
  </div>
</div>
