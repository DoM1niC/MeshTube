<script lang="ts">
  // Gemeinsamer Inhaltsrahmen für den gesamten Studio-Bereich — wie im Admin
  // (mx-auto max-w-6xl). Vorher brachte jede Seite ihren Container selbst mit:
  // Kanäle/Collabs/Live hatten einen, Videos/Kommentare/Analytics liefen dagegen
  // über die volle Breite. Seiten mit eigenem, schmalerem max-w bleiben unberührt
  // und zentrieren sich einfach innerhalb dieses Rahmens.
  let { children } = $props();
</script>

<div class="mx-auto max-w-6xl">
  {@render children()}
</div>
