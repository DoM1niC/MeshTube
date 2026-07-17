<script lang="ts">
  // Mobile Bottom-Navigation (< sm): Start, Shorts, Upload, Profil.
  // Profil öffnet das Nutzermenü-Bottom-Sheet der Topbar (bindable im Layout).
  import { resolveUrl } from '$lib/api';
  import { page } from '$app/state';
  import type { PublicUser } from '@meshtube/shared';

  let { user, onProfile }: { user: PublicUser | null; onProfile: () => void } = $props();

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
    Start
  </a>
  <a href="/shorts" class="{itemClass} {stateClass(page.url.pathname === '/shorts')}">
    <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M9 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm2 5v8l5-4z"
      />
    </svg>
    Shorts
  </a>
  <a
    href={user ? '/upload' : '/login'}
    class="{itemClass} {stateClass(page.url.pathname === '/upload')}"
  >
    <svg class="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
      <circle cx="12" cy="12" r="9" />
      <path stroke-linecap="round" d="M12 8v8M8 12h8" />
    </svg>
    Upload
  </a>
  {#if user}
    <button
      type="button"
      onclick={onProfile}
      data-user-menu-trigger
      class="{itemClass} {stateClass(false)}"
    >
      <span class="h-6 w-6 overflow-hidden rounded-full">
        {#if user.avatarUrl}
          <img
            src={resolveUrl(user.avatarUrl)}
            alt={user.displayName}
            class="h-full w-full object-cover"
          />
        {:else}
          <span
            class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-[10px] font-bold text-white"
          >
            {user.displayName.slice(0, 1).toUpperCase()}
          </span>
        {/if}
      </span>
      Profil
    </button>
  {:else}
    <a href="/login" class="{itemClass} {stateClass(page.url.pathname === '/login')}">
      <svg class="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
        <circle cx="12" cy="8" r="4" />
        <path stroke-linecap="round" d="M4 21c0-4 3.5-6 8-6s8 2 8 6" />
      </svg>
      Anmelden
    </a>
  {/if}
</nav>
