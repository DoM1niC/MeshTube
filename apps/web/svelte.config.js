import adapterNode from '@sveltejs/adapter-node';
import adapterStatic from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

// APP_BUILD=1 baut eine instanz-agnostische SPA (WebView-Inhalt der Capacitor-App)
// nach build-app/; ohne die Variable bleibt alles beim Node-Server-Build.
const isAppBuild = process.env.APP_BUILD === '1';

/** @type {import('@sveltejs/kit').Config} */
const config = {
  preprocess: vitePreprocess(),
  kit: {
    adapter: isAppBuild
      ? adapterStatic({ fallback: 'index.html', pages: 'build-app', assets: 'build-app' })
      : adapterNode(),
  },
};

export default config;
