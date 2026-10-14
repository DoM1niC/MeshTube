<script lang="ts">
  // Ausgelagerter Livechat („Chat in neuem Fenster"). Das Layout schaltet für
  // diesen Pfad in den chromeless-Modus — hier gibt es nur den Chat, der die
  // ganze Fensterhöhe füllt.
  import LiveChat from '#lib/components/LiveChat.svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';

  let { data } = $props();

  // Passwortgeschützter Stream: Das Ticket der Freischaltung liegt im
  // sessionStorage der Live-Seite (ein Popup bekommt davon eine Kopie). Gäste
  // brauchen es, um mitzuschreiben.
  const ticket = $derived.by(() => {
    if (data.stream.playbackToken) return data.stream.playbackToken;
    try {
      return sessionStorage.getItem(`mt_live_ticket_${data.stream.channel.handle}`);
    } catch {
      return null; // SSR oder sessionStorage gesperrt
    }
  });
</script>

<svelte:head>
  <title>{t('chat.title')} — {data.stream.title} — {instanceName()}</title>
</svelte:head>

<div class="bg-surface flex h-dvh flex-col">
  <a
    href="/live/@{data.stream.channel.handle}"
    class="border-line hover:bg-surface-3 flex shrink-0 items-center gap-2 border-b px-3 py-2 text-sm"
  >
    <svg
      class="h-4 w-4 shrink-0 text-zinc-400"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
    >
      <path stroke-linecap="round" stroke-linejoin="round" d="M15 19l-7-7 7-7" />
    </svg>
    <span class="truncate font-medium">{data.stream.title}</span>
  </a>
  <div class="min-h-0 flex-1">
    <LiveChat
      streamId={data.stream.id}
      loggedIn={data.user !== null}
      {ticket}
      popout
      class="h-full"
    />
  </div>
</div>
