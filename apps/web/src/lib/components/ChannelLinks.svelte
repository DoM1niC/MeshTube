<script lang="ts">
  import type { ChannelLink } from '@meshtube/shared';
  import {
    platformMeta,
    channelLinkHref,
    channelLinkDisplay,
    channelLinkTitle,
  } from '#lib/channelLinks.ts';

  let { links }: { links: ChannelLink[] } = $props();
</script>

<ul class="space-y-3">
  {#each links as link (link.platform + link.url)}
    {@const meta = platformMeta[link.platform]}
    {@const title = channelLinkTitle(link)}
    {@const display = channelLinkDisplay(link)}
    <li>
      <a
        href={channelLinkHref(link)}
        target="_blank"
        rel="noopener noreferrer nofollow"
        class="group flex items-start gap-3"
      >
        <span class="mt-0.5 shrink-0 text-zinc-400 transition-colors group-hover:text-zinc-100">
          <svg
            viewBox="0 0 24 24"
            class="h-5 w-5"
            fill={meta.stroke ? 'none' : 'currentColor'}
            stroke={meta.stroke ? 'currentColor' : 'none'}
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d={meta.icon} />
          </svg>
        </span>
        <span class="min-w-0">
          {#if title.toLowerCase() !== display.toLowerCase()}
            <span class="block font-medium">{title}</span>
          {/if}
          <span class="text-accent-text block truncate text-sm group-hover:underline"
            >{display}</span
          >
        </span>
      </a>
    </li>
  {/each}
</ul>
