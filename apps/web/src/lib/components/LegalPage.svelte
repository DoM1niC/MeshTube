<script lang="ts">
  // Anzeige einer rechtlichen Seite (Impressum/Datenschutz/AGB/Kontakt).
  // url gesetzt ⇒ Weiterleitung dorthin. Sonst: inline-Text (Plaintext,
  // Zeilenumbrüche erhalten, XSS-sicher — kein HTML). Beides leer ⇒ Hinweis.
  import { onMount } from 'svelte';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';

  let { title, text, url }: { title: string; text: string; url: string } = $props();

  const redirectUrl = $derived(url.trim());

  onMount(() => {
    if (redirectUrl) window.location.replace(redirectUrl);
  });
</script>

<svelte:head>
  <title>{title} — {instanceName()}</title>
  <!-- Weiterleitung auch ohne JS -->
  {#if redirectUrl}<meta http-equiv="refresh" content="0;url={redirectUrl}" />{/if}
</svelte:head>

<div class="mx-auto max-w-3xl px-4 py-8 sm:py-12">
  <h1 class="mb-6 text-2xl font-bold">{title}</h1>
  {#if redirectUrl}
    <p class="text-sm text-zinc-400">
      {t('legal.redirectingTo')}
      <a href={redirectUrl} rel="noopener noreferrer" class="text-accent-text hover:underline">
        {redirectUrl}
      </a>
      …
    </p>
  {:else if text.trim()}
    <div class="text-sm leading-relaxed whitespace-pre-wrap text-zinc-200">{text}</div>
  {:else}
    <div class="border-line rounded-2xl border border-dashed p-10 text-center text-zinc-400">
      <p>{t('legal.notConfigured', { title })}</p>
    </div>
  {/if}
</div>
