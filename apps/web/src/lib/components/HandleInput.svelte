<script lang="ts">
  // Handle-Eingabe mit Echtzeit-Verfügbarkeitsprüfung (debounced)
  import { apiFetch } from '#lib/api.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { slide } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  let {
    value = $bindable(''),
    excludeChannelId = null,
    originalHandle = null,
  }: {
    value?: string;
    excludeChannelId?: string | null;
    originalHandle?: string | null;
  } = $props();

  type CheckState = 'idle' | 'checking' | 'available' | 'taken' | 'invalid';
  let check = $state<CheckState>('idle');
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  export function isValid(): boolean {
    return check === 'available' || check === 'idle';
  }

  function onInput() {
    clearTimeout(debounceTimer);
    const handle = value.trim().toLowerCase();
    if (!handle || handle === originalHandle) {
      check = 'idle';
      return;
    }
    check = 'checking';
    debounceTimer = setTimeout(async () => {
      try {
        const params = [`handle=${encodeURIComponent(handle)}`];
        if (excludeChannelId) params.push(`exclude=${encodeURIComponent(excludeChannelId)}`);
        const res = await apiFetch(`/api/v1/channels/handle-available?${params.join('&')}`);
        if (!res.ok) {
          check = 'idle';
          return;
        }
        const body = (await res.json()) as { available: boolean; reason: string | null };
        // Inzwischen weitergetippt (oder zurück auf den alten Handle): Das
        // Urteil über die überholte Eingabe sperrte sonst das Speichern
        if (handle !== value.trim().toLowerCase()) return;
        check = body.available ? 'available' : body.reason === 'invalid' ? 'invalid' : 'taken';
      } catch {
        check = 'idle';
      }
    }, 300);
  }
</script>

<div>
  <div class="flex items-center">
    <span
      class="border-line bg-surface-3 rounded-l-lg border border-r-0 px-3 py-2 text-sm text-zinc-400"
    >
      @
    </span>
    <input
      type="text"
      bind:value
      oninput={onInput}
      class="border-line bg-surface-2 w-full rounded-r-lg border px-3 py-2 text-sm outline-none {check ===
      'taken'
        ? 'border-red-500'
        : check === 'available'
          ? 'border-emerald-500'
          : 'focus:border-accent'}"
    />
  </div>
  {#if check === 'checking'}
    <p in:slide={{ duration: 150, easing: quintOut }} class="mt-1 text-xs text-zinc-500">
      {t('studio.handleChecking')}
    </p>
  {:else if check === 'available'}
    <p
      in:slide={{ duration: 150, easing: quintOut }}
      class="mt-1 flex items-center gap-1 text-xs text-emerald-400"
    >
      <svg
        class="h-3.5 w-3.5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
      >
        <path stroke-linecap="round" stroke-linejoin="round" d="m5 13 4 4L19 7" />
      </svg>
      {t('studio.handleAvailable', { handle: value.trim().toLowerCase() })}
    </p>
  {:else if check === 'taken'}
    <p
      in:slide={{ duration: 150, easing: quintOut }}
      class="mt-1 flex items-center gap-1 text-xs text-red-400"
    >
      <svg
        class="h-3.5 w-3.5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
      >
        <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
      </svg>
      {t('studio.handleTaken')}
    </p>
  {:else if check === 'invalid'}
    <p in:slide={{ duration: 150, easing: quintOut }} class="mt-1 text-xs text-red-400">
      {t('studio.handleInvalid')}
    </p>
  {/if}
</div>
