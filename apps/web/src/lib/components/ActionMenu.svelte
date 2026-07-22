<script lang="ts">
  import CommentActionMenu from '$lib/components/CommentActionMenu.svelte';
  import { actionMenuState } from '$lib/ui.svelte';

  // Einmal im Layout gerendert; Listenzeilen öffnen es über openActionMenu/
  // toggleActionMenu. Popover (Rechtsklick/3-Punkte) bzw. Bottom-Sheet (Langdruck).
</script>

<CommentActionMenu
  bind:open={actionMenuState.open}
  variant={actionMenuState.variant}
  x={actionMenuState.x}
  y={actionMenuState.y}
  align={actionMenuState.align}
  items={actionMenuState.items}
  title={actionMenuState.title}
/>
