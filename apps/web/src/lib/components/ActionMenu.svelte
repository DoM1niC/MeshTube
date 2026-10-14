<script lang="ts">
  import { lazyComponent } from '#lib/lazy.svelte.ts';
  import { actionMenuState } from '#lib/ui.svelte.ts';

  // Einmal im Layout gerendert; Listenzeilen öffnen es über openActionMenu/
  // toggleActionMenu. Popover (Rechtsklick/3-Punkte) bzw. Bottom-Sheet (Langdruck).
  // Der Renderer kommt nachgeladen (siehe #lib/lazy.svelte.ts).
  const menu = lazyComponent(() => import('#lib/components/CommentActionMenu.svelte'), {
    idle: true,
  });
  $effect(() => {
    if (actionMenuState.open) void menu.ensure();
  });
</script>

{#if menu.component}
  <menu.component
    bind:open={actionMenuState.open}
    variant={actionMenuState.variant}
    x={actionMenuState.x}
    y={actionMenuState.y}
    align={actionMenuState.align}
    items={actionMenuState.items}
    title={actionMenuState.title}
  />
{/if}
