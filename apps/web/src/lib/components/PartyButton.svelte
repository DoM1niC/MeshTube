<script lang="ts">
  // „Gemeinsam ansehen" in der Aktionszeile (Watch- und Remote-Seite).
  // Nicht in einer Party: startet eine — ab der aktuellen Position. Läuft die
  // Party schon auf diesem Video, zeigt der Knopf „Watch Party" und holt das
  // Panel in den Blick (es steht oft schon da und wird übersehen). In einer
  // anderen Party: erst nachfragen, dann wechseln.
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { t } from '#lib/i18n/index.svelte.ts';
  import {
    flashPartyPanel,
    isPartyVideo,
    leaveParty,
    party,
    startParty,
  } from '#lib/party/party.svelte.ts';
  import { tooltip } from '#lib/tooltip.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';
  import PartyIcon from '#lib/components/PartyIcon.svelte';
  import type { PartyVideoKind } from '@meshtube/shared';

  let {
    kind,
    videoId,
    loggedIn,
    position,
    playing,
  }: {
    kind: PartyVideoKind;
    videoId: string;
    loggedIn: boolean;
    /** Aktuelle Position des eigenen Players — dort beginnt die Party */
    position: () => number;
    /** Läuft der eigene Player gerade? */
    playing: () => boolean;
  } = $props();

  const active = $derived(party.current !== null && isPartyVideo(videoId));
  let busy = false;

  function showPanel() {
    document
      .querySelector('[data-party-panel]')
      ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    flashPartyPanel();
  }

  async function onclick() {
    if (!loggedIn) {
      await goto(`/login?next=${encodeURIComponent(page.url.pathname)}`);
      return;
    }
    if (active) {
      showPanel();
      return;
    }
    if (busy) return;
    if (party.current) {
      const ok = await confirmDialog({
        title: t('party.switchConfirmTitle'),
        message: t('party.switchConfirmMessage'),
        confirmLabel: t('party.start'),
      });
      if (!ok) return;
      await leaveParty();
    }
    busy = true;
    const started = await startParty(kind, videoId, position(), playing());
    busy = false;
    if (!started) return;
    toast(t('party.started'), 'success');
    // Das Panel erscheint gleich (nach dem Rendern) — dann dorthin zeigen
    requestAnimationFrame(showPanel);
  }
</script>

<button
  type="button"
  {onclick}
  aria-pressed={active}
  use:tooltip={t('party.watchTogether')}
  aria-label={t('party.watchTogether')}
  class="flex items-center gap-1.5 rounded-full p-2 text-sm font-semibold transition-colors sm:py-1.5 sm:pr-3.5 sm:pl-3 {active
    ? 'bg-accent/15 text-accent-text hover:bg-accent/25'
    : 'bg-surface-3 hover:bg-line'}"
>
  <PartyIcon class="h-5 w-5" />
  <span class="hidden sm:inline">
    {active ? t('party.title') : t('party.watchTogether')}
  </span>
</button>
