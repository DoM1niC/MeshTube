<script lang="ts">
  import { loginHref } from '#lib/loginLink.ts';
  // Mobile Bottom-Navigation (< sm): Start, Shorts, Upload + 4. Slot.
  // Der 4. Slot ist NICHT Profil (das erreicht man oben rechts über den Avatar):
  // „Live" wenn Livestreaming instanzweit aktiv ist, sonst „Abos" für angemeldete
  // Nutzer bzw. „Anmelden" für Gäste.
  import { page } from '$app/state';
  import type { PublicUser } from '@meshtube/shared';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { swipeFeedLink } from '#lib/swipeFeedLink.ts';

  let { user, livestreaming = false }: { user: PublicUser | null; livestreaming?: boolean } =
    $props();

  const itemClass = 'flex flex-col items-center gap-0.5 text-[10px] transition-colors';
  function stateClass(active: boolean): string {
    return active ? 'text-zinc-100' : 'text-zinc-400 hover:text-zinc-100';
  }
</script>

<nav
  class="border-line bg-surface/95 fixed inset-x-0 bottom-0 z-40 flex h-[calc(3.5rem+var(--mt-safe-bottom))] items-center justify-around border-t pb-[var(--mt-safe-bottom)] backdrop-blur sm:hidden"
>
  <a href="/" class="{itemClass} {stateClass(page.url.pathname === '/')}">
    <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"
      />
    </svg>
    {t('nav.home')}
  </a>
  <a
    href="/shorts"
    {...swipeFeedLink('/shorts')}
    class="{itemClass} {stateClass(page.url.pathname === '/shorts')}"
  >
    <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M9 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm2 5v8l5-4z"
      />
    </svg>
    {t('nav.shorts')}
  </a>
  <a
    href={user ? '/upload' : '/login'}
    class="{itemClass} {stateClass(page.url.pathname === '/upload')}"
  >
    <svg class="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
      <circle cx="12" cy="12" r="9" />
      <path stroke-linecap="round" d="M12 8v8M8 12h8" />
    </svg>
    {t('topbar.upload')}
  </a>
  {#if livestreaming}
    <a href="/live" class="{itemClass} {stateClass(page.url.pathname === '/live')}">
      <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M12 12h.01M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.5 5.5a9 9 0 0 0 0 13M18.5 5.5a9 9 0 0 1 0 13"
        />
      </svg>
      {t('nav.live')}
    </a>
  {:else if user}
    <a href="/abos" class="{itemClass} {stateClass(page.url.pathname === '/abos')}">
      <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <path stroke-linecap="round" stroke-linejoin="round" d="M4 6h16M4 10h16M6 14h12l-6 6z" />
      </svg>
      {t('nav.subscriptions')}
    </a>
  {:else}
    <a href={loginHref()} class="{itemClass} {stateClass(page.url.pathname === '/login')}">
      <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <circle cx="12" cy="8" r="4" />
        <path stroke-linecap="round" d="M4 21c0-4 3.5-6 8-6s8 2 8 6" />
      </svg>
      {t('ui.signIn')}
    </a>
  {/if}
</nav>
