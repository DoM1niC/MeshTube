<script lang="ts">
  import { goto } from '$app/navigation';
  import { confirmDialog, toast } from '$lib/ui.svelte';

  let {
    channelId,
    isOwner = false,
    loggedIn,
    small = false,
  }: {
    channelId: string;
    isOwner?: boolean;
    loggedIn: boolean;
    /** Kompakte Variante, z. B. neben der Kanal-Zeile auf der Watch-Seite */
    small?: boolean;
  } = $props();

  let subscribed = $state(false);
  let busy = $state(false);
  let hovering = $state(false);
  // Eigener Kanal (vom Server gemeldet) → Button verstecken
  let ownChannel = $state(isOwner);

  // Status beim Mount (und bei Kanalwechsel auf derselben Route) laden
  $effect(() => {
    const id = channelId;
    let cancelled = false;
    ownChannel = isOwner;
    void fetch(`/api/v1/subscriptions/status/${id}`)
      .then((res) =>
        res.ok ? (res.json() as Promise<{ subscribed: boolean; isOwner: boolean }>) : null,
      )
      .then((body) => {
        if (!cancelled && body) {
          subscribed = body.subscribed;
          ownChannel = body.isOwner;
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  });

  async function toggle() {
    if (!loggedIn) {
      await goto('/login');
      return;
    }
    if (busy) return;
    if (subscribed) {
      const ok = await confirmDialog({
        title: 'Deabonnieren?',
        message: 'Möchtest du diesen Kanal wirklich deabonnieren?',
        confirmLabel: 'Deabonnieren',
        danger: true,
      });
      if (!ok) return;
    }
    busy = true;
    const res = await fetch(`/api/v1/subscriptions/channel/${channelId}`, {
      method: subscribed ? 'DELETE' : 'POST',
    });
    busy = false;
    const body = (await res.json().catch(() => null)) as {
      subscribed?: boolean;
      error?: { code?: string; message?: string };
    } | null;
    if (res.ok) {
      subscribed = body?.subscribed ?? !subscribed;
      hovering = false;
    } else if (body?.error?.code === 'OWN_CHANNEL') {
      ownChannel = true;
      toast('Den eigenen Kanal kannst du nicht abonnieren.', 'info');
    } else {
      toast(body?.error?.message ?? 'Das hat leider nicht geklappt.', 'error');
    }
  }
</script>

{#if !ownChannel}
  <button
    type="button"
    onclick={toggle}
    onmouseenter={() => (hovering = true)}
    onmouseleave={() => (hovering = false)}
    disabled={busy}
    class="shrink-0 rounded-full font-semibold transition-colors disabled:opacity-60 {small
      ? 'px-3.5 py-1.5 text-xs'
      : 'px-5 py-2 text-sm'} {subscribed
      ? 'bg-surface-3 hover:bg-line text-zinc-200'
      : 'bg-accent hover:bg-accent-hover text-white'}"
  >
    {subscribed ? (hovering ? 'Deabonnieren?' : 'Abonniert') : 'Abonnieren'}
  </button>
{/if}
