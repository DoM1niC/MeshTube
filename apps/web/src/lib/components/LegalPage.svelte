<script lang="ts">
  // Anzeige einer rechtlichen Seite (Impressum/Datenschutz/AGB/Kontakt). Inhalt
  // kommt aus der Instanz-Config (Admin pflegt ihn in den Einstellungen).
  // Plaintext — Zeilenumbrüche/Absätze bleiben erhalten, XSS-sicher (kein HTML).
  let { title, content }: { title: string; content: string } = $props();
</script>

<svelte:head>
  <title>{title} — MeshTube</title>
</svelte:head>

<div class="mx-auto max-w-3xl px-4 py-8 sm:py-12">
  <h1 class="mb-6 text-2xl font-bold">{title}</h1>
  {#if content.trim()}
    <div class="text-sm leading-relaxed whitespace-pre-wrap text-zinc-200">{content}</div>
  {:else}
    <div class="border-line rounded-2xl border border-dashed p-10 text-center text-zinc-400">
      <p>Für diese Instanz ist „{title}" nicht hinterlegt.</p>
    </div>
  {/if}
</div>
