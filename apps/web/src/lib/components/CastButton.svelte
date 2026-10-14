<script lang="ts">
  // Knopf „Auf dem Fernseher abspielen" (Topbar, Player, Aktionszeile). Nur
  // sichtbar, wenn es überhaupt einen Fernseher gibt — wer keinen hat, soll
  // kein Symbol sehen, das ins Leere führt (der Weg zum Koppeln steht unter
  // „Gerät verbinden"). Auf dem Fernseher selbst nie.
  import type { CastItemRef } from '@meshtube/shared';
  import { cast, openCastPicker } from '#lib/cast/sender.svelte.ts';
  import CastIcon from '#lib/components/CastIcon.svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { tooltip } from '#lib/tooltip.ts';
  import { tv } from '#lib/tv.svelte.ts';

  let {
    item = null,
    startAt,
    list = null,
    label = false,
    place,
    class: className = '',
    iconClass = 'h-5 w-5',
  }: {
    /** Das soll nach der Auswahl gleich dort laufen (null = nur verbinden/trennen) */
    item?: CastItemRef | null;
    /** Aktuelle Position des lokalen Players — dort geht es am Fernseher weiter */
    startAt?: () => number;
    /** Liste, aus der das Element kommt (playContextQuery) — der Fernseher spielt sie weiter */
    list?: string | null;
    /** Beschriftung neben dem Symbol (Aktionszeile) */
    label?: boolean;
    /** Wo der Knopf sitzt (data-cast-button) — für Tests und Styling-Hooks */
    place?: 'topbar' | 'player' | 'actions' | 'live';
    class?: string;
    iconClass?: string;
  } = $props();

  const visible = $derived(!tv.active && (cast.session !== null || cast.screens.length > 0));
  const connected = $derived(cast.session !== null);
  const text = $derived(
    connected ? t('cast.connectedTo', { name: cast.session?.name ?? '' }) : t('cast.button'),
  );
</script>

{#if visible}
  <button
    type="button"
    class={className}
    data-cast-button={place}
    aria-label={text}
    use:tooltip={text}
    onclick={(event) => {
      event.stopPropagation();
      openCastPicker(item, startAt?.(), list);
    }}
  >
    <CastIcon {connected} class="{iconClass} {connected ? 'text-accent-text' : ''}" />
    {#if label}
      <!-- Mobil nur das Symbol — die Aktionszeile ist dort eng -->
      <span class="max-sm:hidden">{t('cast.buttonShort')}</span>
    {/if}
  </button>
{/if}
