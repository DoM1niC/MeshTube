import adapterNode from '@sveltejs/adapter-node';
import adapterStatic from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

// APP_BUILD=1 baut eine instanz-agnostische SPA (WebView-Inhalt der Capacitor-App)
// nach build-app/; ohne die Variable bleibt alles beim Node-Server-Build.
const isAppBuild = process.env.APP_BUILD === '1';

// Svelte schreibt im Server-Bild an <img>/<video> mit onload/onerror den
// Handler `this.__e=event`: Er merkt sich ein Ereignis, das VOR der Hydration
// kommt, und Svelte spielt es danach nach. Ohne diese Freigabe blockierte die
// CSP genau das — ein früh geladenes Short-Vorschaubild setzte kein Seiten-
// verhältnis, ein kaputtes Vorschaubild bekam keine Ersatzgrafik. 'unsafe-hashes'
// erlaubt NUR Handler mit genau diesem Hash, kein anderes Inline-Script.
const SVELTE_EVENT_REPLAY = 'sha256-7dQwUgLau1NFCCGjfn9FsYptB6ZtWxJin6VohGIu20I=';

// CSP NUR im echten Produktions-Build erzwingen. Im Dev-Server (und beim
// App-Build) würde sie sonst das Theme-Inline-Script (im Dev ungehasht) sowie
// HTTP-LAN-Dienste wie MediaMTX (http://…:8888/8889) blockieren. In echter
// Produktion läuft alles über HTTPS, dann greifen die https-Quellen sauber.
const enableCsp = !isAppBuild && process.env.NODE_ENV === 'production';

export default defineConfig({
  plugins: [
    tailwindcss(),
    sveltekit({
      preprocess: vitePreprocess(),
      adapter: isAppBuild
        ? adapterStatic({
            fallback: 'index.html',
            pages: 'build-app',
            assets: 'build-app',
          })
        : adapterNode(),

      // Content-Security-Policy nur für den Web-Server-Build. SvelteKit ergänzt
      // script-src um Nonces für seine EIGENEN Scripts — NICHT für Inline-Scripts in
      // app.html (deshalb liegt das Theme-Init als externe static/theme-init.js vor,
      // die 'self' abdeckt). Die breiten img-/media-/connect-Quellen
      // sind für die Föderation nötig (Avatare/Thumbnails/HLS fremder Instanzen),
      // blob:/worker-src für hls.js (MSE + Worker), wss: für den Livechat,
      // cdn.jsdelivr.net für Twemoji-Emojis. Die Capacitor-App (adapter-static,
      // WebView, spricht evtl. http-Instanzen an) bleibt bewusst ohne CSP.
      csp: !enableCsp
        ? undefined
        : {
            mode: 'auto',
            directives: {
              'default-src': ['self'],
              'script-src': ['self', 'unsafe-hashes', SVELTE_EVENT_REPLAY],
              'style-src': ['self', 'unsafe-inline'],
              'style-src-attr': ['unsafe-inline'],
              'img-src': ['self', 'data:', 'https:', 'blob:'],
              'media-src': ['self', 'https:', 'blob:'],
              'connect-src': ['self', 'https:', 'wss:'],
              'font-src': ['self', 'data:'],
              'worker-src': ['self', 'blob:'],
              'object-src': ['none'],
              'base-uri': ['self'],
              'frame-ancestors': ['self'],
              'form-action': ['self'],
            },
          },
    }),
  ],
  server: {
    // Im LAN lauschen (0.0.0.0), damit der Dev-Server von echten Geräten
    // erreichbar ist (z. B. iPhone/Android unter http://10.4.0.2:5173).
    host: true,
    proxy: {
      // ws: true → auch die Livechat-WebSocket (/api/v1/chat/:streamId) weiterreichen
      '/api': { target: 'http://localhost:3000', ws: true },
      '/media': 'http://localhost:3000',
      '/ap': 'http://localhost:3000',
      '/.well-known': 'http://localhost:3000',
      '/nodeinfo': 'http://localhost:3000',
      '/robots.txt': 'http://localhost:3000',
      '/sitemap.xml': 'http://localhost:3000',
      '/sitemaps': 'http://localhost:3000',
    },
  },
});
